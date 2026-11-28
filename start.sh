#!/usr/bin/env bash
# =====================================================================
#  墨引 · AI 小说工坊 —— macOS / Linux 启动脚本
#  · 用法：bash start.sh            （macOS 也可直接双击同目录的「启动.command」）
#  · 首次运行会在本目录安装 Electron 运行时（约 100 MB，走 npmmirror 镜像）
#  · 启动后主进程的日志直接留在当前终端，方便排查问题
# =====================================================================
set -euo pipefail

cd "$(dirname "$0")"
APP_DIR="$(pwd)"

ELECTRON_MIRROR_URL="https://registry.npmmirror.com/-/binary/electron/"

say() { printf '%s\n' "$*"; }

usage_node() {
  cat <<'EOF'
[错误] 未检测到 Node.js / npm
       首次运行需要 Node.js 18 或更高版本（含 npm）来安装 Electron 运行时。
       1) macOS：brew install node，或到 https://nodejs.org/zh-cn 下载 LTS 安装包；
       2) Linux：用发行版包管理器安装，例如 sudo apt install nodejs npm；
       3) 装好后重新执行 bash start.sh。

[ERROR] Node.js / npm not found.
       Node.js 18+ (with npm) is required once to install the Electron runtime.
       1) macOS: brew install node, or download the LTS installer from nodejs.org;
       2) Linux: install with your package manager, e.g. sudo apt install nodejs npm;
       3) Then run: bash start.sh
EOF
}

usage_install() {
  cat <<'EOF'
[错误] 依赖安装失败，程序无法启动。
       1) 确认网络可访问 registry.npmmirror.com；
       2) 代理环境先设置 HTTPS_PROXY，例如 export HTTPS_PROXY=http://127.0.0.1:7890；
       3) 确认当前目录可写（不要放在只读目录或需要管理员权限的路径下）；
       4) 手动排查：在本目录执行 npm install --verbose 查看完整日志。

[ERROR] Failed to install dependencies; the application cannot start.
       1) Make sure registry.npmmirror.com is reachable;
       2) Behind a proxy, export HTTPS_PROXY=http://127.0.0.1:7890 first;
       3) Make sure the current directory is writable;
       4) For details, run: npm install --verbose
EOF
}

# ---------- 定位 Electron 可执行文件 ----------
case "$(uname -s)" in
Darwin)
  OS_NAME="macOS"
  ELECTRON_BIN="$APP_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
  ;;
Linux)
  OS_NAME="Linux"
  ELECTRON_BIN="$APP_DIR/node_modules/electron/dist/electron"
  ;;
*)
  OS_NAME="$(uname -s)"
  say "[错误] 本脚本只支持 macOS / Linux，当前系统：$OS_NAME"
  say "        Windows 请双击「启动.cmd」；其它情况可在本目录执行 npm start。"
  say "[ERROR] This script supports macOS / Linux only (detected: $OS_NAME)."
  exit 1
  ;;
esac

# ---------- 缺少运行时则安装依赖 ----------
if [ ! -x "$ELECTRON_BIN" ]; then
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    usage_node
    exit 1
  fi

  say "[安装] 首次运行：正在安装 Electron 运行时，约 100 MB…"
  say "       已设置 ELECTRON_MIRROR=$ELECTRON_MIRROR_URL"
  say "       请保持网络畅通，安装期间不要关闭本窗口。"
  say ""
  export ELECTRON_MIRROR="$ELECTRON_MIRROR_URL"

  if ! npm install --no-audit --no-fund; then
    say ""
    say "[提示] 默认源未成功，改用 npmmirror 源重试一次…"
    export npm_config_registry="https://registry.npmmirror.com/"
    if ! npm install --no-audit --no-fund; then
      say ""
      usage_install
      exit 1
    fi
  fi

  if [ ! -x "$ELECTRON_BIN" ]; then
    say "[错误] 依赖已安装，但没有找到 Electron 可执行文件："
    say "       $ELECTRON_BIN"
    say "       可能是只装了 npm wrapper 而没有下载二进制，请重装一次："
    say "       rm -rf node_modules/electron && ELECTRON_MIRROR=$ELECTRON_MIRROR_URL npm install"
    say "[ERROR] Electron binary not found after install; run the command above."
    exit 1
  fi
  say ""
fi

say "[启动] 正在打开「墨引 · AI 小说工坊」（$OS_NAME）…"
say "       程序目录：$APP_DIR"
say "       数据目录：见应用内「设置 → 数据目录」"
exec "$ELECTRON_BIN" "$APP_DIR" "$@"
