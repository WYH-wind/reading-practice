# 阅读练习 2.0.1

本地优先的 macOS 英语阅读工具。支持文章与文件夹、跨段标注、离线词典、独立词汇库、FSRS 复习、学习日历、可选 AI 和完整备份。

升级依据见 [项目审查与升级优化方案](docs/项目审查与升级优化方案-2026-11-07.md)，实现、证据和验证边界见 [升级实施记录](docs/升级实施记录.md)。历史版本说明保留在 [v1.7 README](docs/history/README-v1.7.md)。

## 开发与验证

需要 Node.js 24 或更新版本、Rust stable、macOS Xcode Command Line Tools。仓库包含锁文件，使用 `npm ci`。首次完整 Rust 编译需要下载依赖。

```sh
npm ci
npm run dev          # 浏览器开发，http://localhost:1420
npm run tauri dev    # macOS 桌面开发
npm run test:report  # 一键运行测试并输出 JUnit、逐项结果、日志与性能基线至 artifacts/tests
npm run check        # 类型 + 回归/界面/存储契约测试 + 70 项算法验证 + 生产构建
npm run test:rust    # 原生事务、迁移、原子文件、网络地址约束（使用本机缓存）
npm run benchmark    # 100 / 1000 / 10000 条合成数据基线
npm run format:check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
npm run notices      # 依赖变更后更新随应用分发的第三方声明
npm run package:dmg  # app + 无需 Finder 自动化的 DMG + 完整性验证
```

产物在 `src-tauri/target/release/bundle/`。当前构建面向本机架构；没有配置 Developer ID 签名和 Apple 公证，不会自动发布。CI 配置为 Ubuntu 前端检查和 macOS Rust 测试，远端 CI 需推送后运行。

## 使用变化

- 阅读页保留上次段落位置；在当前目录和排序中切换文章。窄窗侧栏以抽屉打开，正文不再被三栏挤压。
- 编辑会话固定文章身份。离开时选择保存、放弃或继续编辑；草稿按文章隔离，保存检查修订冲突，历史版本可恢复为新修订。
- 高亮、单词笔记和跨段笔记均可编辑、删除或明确加入词汇。标注默认不强制收词；设置可调整单词笔记默认勾选。词汇收藏与是否参与复习相互独立。
- 删除文章或笔记后，已收录词汇及其归档出处继续保留。软删除可从设置的回收站恢复；彻底删除原文会移除对应出处关联，属于不可恢复操作。
- 每日复习分批进行，到期旧词优先，新词默认每天 10 个。评分按真实到期时刻调度，未到期学习步等待，可撤销上一张。无释义卡片需先补充答案。
- 日历和统计区分现存资料与真实历史活动。v1 没有完整复习日志，只能保留已有的最后一次复习和创建/完成时间，不会虚构过去的评分次数。
- AI 默认关闭。端点支持 HTTPS 或本机回环 HTTP。macOS Key 存系统钥匙串，前端无法读取已存 Key；浏览器开发模式只在当前页面会话保留 Key。输入明确的请求才会向所配置服务发送上下文。

## 数据、迁移与恢复

桌面数据库沿用原位置 `~/Library/Application Support/com.wyh.readingpractice/reading.db`。浏览器开发使用独立 localStorage，两者不共享资料。请勿在开发工具中清除浏览器站点数据后期待仍能找回开发数据。

v1 数据库首次升级前，SQLite 使用 `VACUUM INTO` 创建含 WAL 一致内容的 `backups/pre-v2-*.sqlite` 保护副本，然后在事务中迁移。失败会阻断打开并保留旧资料。应用不应直接降级打开已经升级的数据库。如需退回旧版，先退出所有版本，另行保留完整当前数据目录，再用升级前副本恢复 `reading.db`，避免遗留旧 WAL/SHM 文件。推荐优先使用新版 JSON 导入恢复。

设置的完整 JSON 备份包含资料、标注、词汇出处、复习日志、活动、文章修订、允许的偏好、草稿和 AI 对话；不含 API Key 或系统钥匙串。备份可能含私人原文和对话，请妥善保管。导入会先校验结构、版本和引用，显示新增/冲突预览，再创建保护点，最后在单一事务中提交。支持只追加、采用较新记录、完整覆盖。应用内保护点不是独立设备备份。

自动快照在应用运行时每天检查，普通快照滚动保留 7 份；覆盖/合并前的保护点独立保留。应用退出期间不会自动备份。手动导出和读取文件有 50MB 上限，普通文章有 50 万字符上限。设置页显示快照失败原因、回收站、实际数据库路径，并可导出不含资料内容的诊断信息。

数据库提交与浏览器偏好恢复分属两个存储，不能跨 SQLite/localStorage 做单一事务；偏好写入失败会单独报告，恢复前保护点仍保留。

## 结构

```text
src/db/storeRepo.ts       唯一领域实现：资料、标注、词汇、复习、恢复
src/db/schema.ts          v1/v2 备份规范、闭合字段与引用校验
src/db/schema-columns.json TypeScript/Rust 共同字段清单
src/db/{memory,sqlite}Repo.ts  浏览器与原生持久化适配器
src-tauri/src/store.rs    单连接 SQLite 事务、迁移、乐观修订
src-tauri/src/desktop.rs  原生文件选择、原子保存、受控快照目录
src-tauri/src/ai.rs       系统凭据、受控 HTTP、流式取消
src/lib/                 HTML/锚点/排程/词典/草稿/AI/备份
src/components/          共享对话框、浮层、编辑器、阅读组件
src/pages/               懒加载业务页面
```

领域术语和不变量见 [CONTEXT.md](CONTEXT.md)，关键决策见 [ADR](docs/adr/0001-reliable-local-store.md)。

完整场景、前置条件、操作步骤和预期结果见 [测试用例与执行报告](docs/测试用例与执行报告-2026-11-08.md)。测试使用隔离数据和模拟 AI 传输；真实服务与原生人工项目单独标记。

## 依赖与验证边界

ECDICT mini 含 57,829 个词条，来源 [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)，按频率与考纲筛选，使用 MIT 许可。完整第三方声明在 `public/THIRD_PARTY_NOTICES.txt`，也可在“设置 → 关于与快捷键”导出。

当前 `npm audit` 仍报告 Quill 2.0.3 的一项低危 HTML export XSS 告警，上游尚无补丁版本，见 [GHSA-v3m3-f69x-jf25](https://github.com/advisories/GHSA-v3m3-f69x-jf25)。应用不调用其 HTML export 接口，限制格式，输入和存储均经过 parse5 白名单重建，并启用 CSP；这些措施降低相关路径风险，不代表上游漏洞已经修复。未进行第三方源码全面安全审计。

自动测试与浏览器界面验收均使用隔离数据，没有打开或修改真实用户 SQLite。已在独立标识的 macOS 验收应用验证离线词典、SQLite、窗口关闭保护、快照、恢复和原生导出。真实 AI 服务、用户钥匙串授权、完整原生窗口尺寸矩阵与签名分发仍须在相应环境验证。云同步、手机端不属于本次桌面升级。
