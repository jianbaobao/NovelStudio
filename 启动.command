#!/usr/bin/env bash
# 用途：macOS 在 Finder 里双击本文件启动「墨引 · AI 小说工坊」（会开一个终端窗口，日志留在窗口里）。
# 它实际只做一件事：切到本目录，用 bash 执行同目录的 start.sh；如果 start.sh 已经可执行就直接 exec 它。
# 若双击提示「无法打开，因为来自身份不明的开发者」：右键 → 打开，或先执行 chmod +x 启动.command start.sh。
set -euo pipefail

cd "$(dirname "$0")"

printf '%s\n' "[提示] 正在启动「墨引 · AI 小说工坊」，启动日志显示在本窗口。"
printf '%s\n' ""

if [ -x "./start.sh" ]; then
  exec ./start.sh "$@"
fi

# 从 Windows 共享盘 / 压缩包拷贝过来时 start.sh 往往没有执行权限，用 bash 直接跑
exec /usr/bin/env bash ./start.sh "$@"
