#!/usr/bin/env bash
# One time setup. Run it through Claude (device_bash), not in your own Terminal, so the
# dependencies are built for the shell Claude uses. Checks the tools the pipeline needs, installs dependencies,
# puts yt-dlp in vendor/py, and creates your private config files from the examples.
set -euo pipefail
cd "$(dirname "$0")"

./scripts/check-env.sh || true
echo

missing=()
for tool in node npm python3 ffmpeg ffprobe tesseract; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "Missing tools: ${missing[*]}"
  echo "They must exist in the shell this script runs in. When Claude runs it through device_bash,"
  echo "that is Claude's Linux shell, not your own Terminal. Tell Claude which are missing."
  exit 1
fi

node_major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$node_major" -lt 22 ]; then
  echo "Node 22 or newer is required. You have $(node -v)."
  exit 1
fi

npm install
python3 -m pip install --quiet --upgrade --target vendor/py yt-dlp
# The Warzone kill card reader needs these. Only installed when the shell does not have them.
python3 -c 'import numpy, PIL' 2>/dev/null || python3 -m pip install --quiet --upgrade --target vendor/py numpy pillow
[ -f config/pipeline.json ] || cp config/pipeline.example.json config/pipeline.json
[ -f config/creator-profile.md ] || cp config/creator-profile.example.md config/creator-profile.md
npm run --silent typecheck

echo
echo "Install done."
echo "Next: tell Claude to continue the setup in START-HERE.md."
