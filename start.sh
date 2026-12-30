#!/bin/sh
# Starts Social Media Management on macOS and Linux. Run it with: sh start.sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install the LTS version from https://nodejs.org and run this again."
  exit 1
fi
exec node scripts/start.mjs
