use futures_util::StreamExt;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::sync::{oneshot, Mutex};

#[derive(Default)]
pub struct AiRequests {
    active: HashMap<String, oneshot::Sender<()>>,
    cancelled: HashSet<String>,
}
pub struct AiState(pub Mutex<AiRequests>);
fn endpoint(base: &str) -> Result<reqwest::Url, String> {
    let mut u = reqwest::Url::parse(base).map_err(|_| "接口地址无效")?;
    let local = matches!(
        u.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if !(u.scheme() == "https" || (u.scheme() == "http" && local))
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("仅支持 HTTPS 或本机回环 HTTP，地址中不能包含凭据、查询或片段".into());
    }
    let path = format!("{}/chat/completions", u.path().trim_end_matches('/'));
    u.set_path(&path);
    Ok(u)
}
fn account(base: &str) -> Result<String, String> {
    let mut u = endpoint(base)?;
    u.set_path("");
    Ok(u.origin().ascii_serialization())
}
#[cfg(target_os = "macos")]
fn key(base: &str) -> Result<Option<Vec<u8>>, String> {
    match security_framework::passwords::get_generic_password(
        "com.wyh.readingpractice.ai",
        &account(base)?,
    ) {
        Ok(k) => Ok(Some(k)),
        Err(e) if e.code() == -25300 => Ok(None),
        Err(_) => Err("无法访问钥匙串，请检查系统授权".into()),
    }
}
#[cfg(not(target_os = "macos"))]
fn key(_base: &str) -> Result<Option<Vec<u8>>, String> {
    Ok(None)
}
#[tauri::command]
pub fn ai_key_set(base_url: String, password: String) -> Result<(), String> {
    let user = account(&base_url)?;
    if password.len() > 8192 {
        return Err("Key 过长".into());
    }
    #[cfg(target_os = "macos")]
    {
        if password.is_empty() {
            match security_framework::passwords::delete_generic_password(
                "com.wyh.readingpractice.ai",
                &user,
            ) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == -25300 => Ok(()),
                Err(_) => Err("无法删除钥匙串凭据".into()),
            }
        } else {
            security_framework::passwords::set_generic_password(
                "com.wyh.readingpractice.ai",
                &user,
                password.as_bytes(),
            )
            .map_err(|_| "无法保存到钥匙串".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (user, password);
        Err("当前平台尚未配置安全凭据存储，请使用无鉴权本机服务".into())
    }
}
#[tauri::command]
pub fn ai_key_status(base_url: String) -> Result<bool, String> {
    Ok(key(&base_url)?.is_some())
}
#[derive(Deserialize)]
pub struct Message {
    role: String,
    content: String,
}
#[tauri::command]
pub async fn ai_cancel(request_id: String, state: tauri::State<'_, AiState>) -> Result<(), String> {
    let mut state = state.0.lock().await;
    if let Some(sender) = state.active.remove(&request_id) {
        let _ = sender.send(());
    } else if state.cancelled.len() < 100 {
        state.cancelled.insert(request_id);
    }
    Ok(())
}
#[tauri::command]
pub async fn ai_stream(
    base_url: String,
    model: String,
    messages: Vec<Message>,
    request_id: String,
    on_chunk: Channel<String>,
    state: tauri::State<'_, AiState>,
) -> Result<String, String> {
    let url = endpoint(&base_url)?;
    if messages.is_empty()
        || messages.len() > 42
        || model.is_empty()
        || model.len() > 200
        || messages
            .iter()
            .any(|m| !matches!(m.role.as_str(), "system" | "user" | "assistant"))
        || messages.iter().map(|m| m.content.len()).sum::<usize>() > 200_000
    {
        return Err("对话内容过长或格式不正确".into());
    }
    let credential = key(&base_url)?;
    let (sender, receiver) = oneshot::channel();
    {
        let mut requests = state.0.lock().await;
        if requests.cancelled.remove(&request_id) {
            return Err("已停止".into());
        }
        if requests.active.len() >= 4 {
            return Err("同时请求过多，请稍后重试".into());
        }
        requests.active.insert(request_id.clone(), sender);
    }
    let work = async {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "无法初始化网络请求")?;
        let msgs = messages
            .into_iter()
            .map(|m| serde_json::json!({"role":m.role,"content":m.content}))
            .collect::<Vec<_>>();
        let mut request=client.post(url).json(&serde_json::json!({"model":model,"messages":msgs,"stream":true,"max_tokens":1500,"temperature":0.3}));
        if let Some(k) = credential {
            request = request.bearer_auth(String::from_utf8(k).map_err(|_| "凭据编码无效")?);
        }
        let res = request
            .send()
            .await
            .map_err(|_| "连接失败或超时，请检查服务地址和网络")?;
        if !res.status().is_success() {
            return Err(format!(
                "AI 请求失败（HTTP {}），请检查模型、凭据和服务状态",
                res.status().as_u16()
            ));
        }
        let json = res
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .contains("application/json");
        if json {
            let mut stream = res.bytes_stream();
            let mut bytes = Vec::new();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|_| "连接中断，请重试")?;
                if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
                    return Err("AI 返回内容过长".into());
                }
                bytes.extend_from_slice(&chunk);
            }
            let body: serde_json::Value =
                serde_json::from_slice(&bytes).map_err(|_| "AI 返回格式无效")?;
            let content = body["choices"][0]["message"]["content"]
                .as_str()
                .ok_or("AI 返回格式无效")?;
            return Ok(format!(
                "data: {}\n\n",
                serde_json::json!({"choices":[{"delta":{"content":content}}]})
            ));
        }
        let mut stream = res.bytes_stream();
        let mut all = Vec::new();
        let mut pending = Vec::new();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|_| "连接中断，请重试")?;
            all.extend_from_slice(&bytes);
            pending.extend_from_slice(&bytes);
            if all.len() > 2 * 1024 * 1024 {
                return Err("AI 返回内容过长".into());
            }
            if let Ok(text) = std::str::from_utf8(&pending) {
                on_chunk.send(text.to_string()).map_err(|_| "页面已关闭")?;
                pending.clear();
            }
        }
        if !pending.is_empty() {
            return Err("AI 返回了无效的 UTF-8 数据".into());
        }
        Ok(String::from_utf8(all).map_err(|_| "返回数据编码无效")?)
    };
    let result = tokio::select! {r=work=>r,_=receiver=>Err("已停止".into())};
    state.0.lock().await.active.remove(&request_id);
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoints_restrict_transport_and_credentials() {
        assert!(endpoint("https://api.example.org/v1").is_ok());
        assert!(endpoint("http://127.0.0.1:11434/v1").is_ok());
        for bad in [
            "http://example.org/v1",
            "file:///etc/passwd",
            "https://key:secret@example.org/v1",
            "https://example.org/v1?key=secret",
        ] {
            assert!(endpoint(bad).is_err(), "{bad}");
        }
    }
}
