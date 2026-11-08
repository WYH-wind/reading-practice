import { Component, type ReactNode } from "react";
import { recordFailure } from "../lib/diagnostics";
export default class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    recordFailure("render");
  }
  render() {
    return this.state.failed ? (
      <div className="empty">
        <h2>这一页暂时无法显示</h2>
        <p>已经保存的资料仍在本机。请重新载入页面后重试。</p>
        <button className="btn btn-primary" onClick={() => location.reload()}>
          重新载入
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
