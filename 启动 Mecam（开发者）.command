#!/bin/bash
# Mecam developer launcher for macOS: installs dependencies, builds, and serves on http://127.0.0.1:5175/.
# (Players should use the download package from the GitHub Releases page instead; it needs no build.)
cd "$(dirname "$0")" || exit 1
# Always the same address (http://127.0.0.1:5175): the browser keeps your stickers and sounds per address, so a
# changing port made them seem to disappear. An old Mecam window still holding the port is closed first.
PORT=5175
OLD=$(lsof -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null | head -1)
if [ -n "$OLD" ]; then
  if ps -o command= -p "$OLD" | grep -q "vite preview"; then echo "Closing the previous Mecam window on port $PORT..."; kill "$OLD"; sleep 1;
  else echo "Port $PORT is used by another program ($(ps -o comm= -p "$OLD")). Close it and run this again."; read -r -p "Press Enter to close"; exit 1; fi
fi
if [ -z "$PORT" ]; then echo "No free port between 5174 and 5189."; read -r -p "Press Enter to close"; exit 1; fi
if ! command -v node >/dev/null 2>&1; then echo "Node.js is required (https://nodejs.org, v20+)."; read -r -p "Press Enter to close"; exit 1; fi
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then echo "Installing dependencies..."; npm ci || npm install || { read -r -p "npm install failed. Press Enter"; exit 1; }; fi
# A sticker pack zip (downloaded from "Make my uploads the built-in set") placed in this folder becomes the built-in set.
ZIP=$(ls -t mecam-pack*.zip 2>/dev/null | head -1)
if [ -n "$ZIP" ] && [ "$ZIP" -nt public/packs/default/.installed ]; then
  echo "Installing sticker pack $ZIP as the built-in set..."
  rm -rf public/packs/default && mkdir -p public/packs/default && unzip -q -o "$ZIP" -d public/packs/default && touch public/packs/default/.installed
fi
echo "Building..."; npm run build || { read -r -p "Build failed. Press Enter"; exit 1; }
( sleep 2; open "http://127.0.0.1:$PORT/" ) &
echo "Serving on http://127.0.0.1:$PORT/  (close this window or press Ctrl+C to stop)"
exec npx vite preview --port $PORT --strictPort --host 127.0.0.1
