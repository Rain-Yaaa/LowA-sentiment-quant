#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if [ ! -f config.js ]; then
  cp config.example.js config.js
  echo "First run: created config.js. Please edit it, then run again."
  if [ -n "${EDITOR:-}" ]; then
    "$EDITOR" config.js
  else
    echo "Use: nano config.js"
  fi
  exit 0
fi

if command -v python3 >/dev/null 2>&1; then
  echo "Open http://localhost:8080 in your browser."
  python3 -m http.server 8080
elif command -v python >/dev/null 2>&1; then
  echo "Open http://localhost:8080 in your browser."
  python -m http.server 8080
elif command -v npx >/dev/null 2>&1; then
  echo "Open http://localhost:3000 in your browser."
  npx --yes serve -l 3000 .
else
  echo "Python or Node.js is required."
  exit 1
fi
