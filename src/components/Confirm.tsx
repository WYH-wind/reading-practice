import { useCallback, useState } from "react";

interface ConfirmState {
  message: string;
  label: string;
  resolve: (v: boolean) => void;
}

/**
 * 应用内确认弹窗（替代 window.confirm）：
 * Tauri 的 WKWebView 壳（wry）未实现 confirm 代理，原生 confirm 恒返回 false，
 * 会导致删除操作静默取消——所有确认交互必须走本组件。
 */
export function useConfirm() {
  const [state, setState] = useState<ConfirmState | null>(null);

  const confirm = useCallback(
    (message: string, label = "删除") =>
      new Promise<boolean>((resolve) => {
        setState({ message, label, resolve });
      }),
    []
  );

  const dialog = state ? (
    <div className="modal-overlay confirm-overlay">
      <div className="modal confirm-modal" role="alertdialog" aria-label="确认操作">
        <p className="confirm-message">{state.message}</p>
        <div className="modal-actions">
          <button
            className="btn"
            onClick={() => {
              state.resolve(false);
              setState(null);
            }}
          >
            取消
          </button>
          <button
            className="btn btn-danger"
            onClick={() => {
              state.resolve(true);
              setState(null);
            }}
          >
            {state.label}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return { confirm, dialog };
}
