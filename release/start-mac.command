#!/bin/bash
# Mecam for macOS: double-click to start. (First time: right-click > Open, then Open.)
cd "$(dirname "$0")" || exit 1
if command -v node >/dev/null 2>&1; then exec node serve.mjs; fi
if command -v python3 >/dev/null 2>&1 && python3 -c "import sys" >/dev/null 2>&1; then
  ( sleep 1.5; open "http://127.0.0.1:5175/" ) &
  echo "Mecam 已启动: http://127.0.0.1:5175/  (关掉这个窗口就会停止)"
  exec python3 -m http.server 5175 --bind 127.0.0.1 --directory app
fi
echo ""
echo "需要先安装 Node.js（免费）：https://nodejs.org  （国内镜像：https://npmmirror.com/mirrors/node/ ）"
echo "Mecam needs Node.js: https://nodejs.org  — install it, then double-click this file again."
read -r -p "按回车关闭 / Press Enter to close"
