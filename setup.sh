#!/bin/sh
# 一键环境准备 + 依赖安装（首次开发前运行：sh setup.sh）
set -e
cd "$(dirname "$0")"

command -v node >/dev/null 2>&1 || {
  echo "❌ 未检测到 Node.js，请先安装（https://nodejs.org 或 brew install node）后重新运行。"
  exit 1
}
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("需要 Node.js 24 或更新版本，请先切换 Node 版本。"); process.exit(1); }'
echo "✅ node $(node -v) / npm $(npm -v)"

if ! command -v cargo >/dev/null 2>&1; then
  echo "⚠️  未检测到 Rust（Tauri 需要），开始安装 rustup…"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  . "$HOME/.cargo/env"
fi
echo "✅ $(cargo --version)"

if ! xcode-select -p >/dev/null 2>&1; then
  echo "⚠️  未检测到 Xcode Command Line Tools，正在弹出系统安装……"
  xcode-select --install
  echo "   安装完成后重新运行本脚本。"
  exit 1
fi
echo "✅ Xcode CLT 已就绪"

echo "📦 安装前端依赖…"
npm ci

echo ""
echo "🎉 环境就绪。启动开发模式："
echo "   npm run tauri dev     （首次 Rust 编译约需几分钟）"
echo "   npm run tauri build   （打包 .app / .dmg，图标已包含）"
