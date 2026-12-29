#!/usr/bin/env bash
# Compatibility check. Run through Claude's shell (device_bash) from the repo folder.
# Prints facts only. The game-night-setup skill decides what to do about them.
cd "$(dirname "$0")/.."
echo "shell_os: $(uname -s) $(uname -m)"
echo "folder: $(pwd)"
for tool in node npm python3 ffmpeg ffprobe tesseract; do
  if command -v "$tool" >/dev/null 2>&1; then echo "tool_$tool: ok"; else echo "tool_$tool: MISSING"; fi
done
if PYTHONPATH="vendor/py:${PYTHONPATH:-}" python3 -c "import numpy, PIL" 2>/dev/null; then echo "python_numpy_pillow: ok"; else echo "python_numpy_pillow: MISSING (install.sh adds them)"; fi
echo "node_version: $(node -v 2>/dev/null || echo none)  (needs 22 or newer)"
t=".envcheck.$$"
if touch "$t" 2>/dev/null; then
  echo "folder_writable: ok"
  if ln -s "$t" "$t.link" 2>/dev/null && [ -L "$t.link" ] && [ "$(cat "$t.link" 2>/dev/null; echo x)" = "x" ]; then
    echo "symlinks: ok"
  else
    echo "symlinks: FAIL (upload-folder will copy files instead)"
  fi
  rm -f "$t" "$t.link" 2>/dev/null
  [ -e "$t" ] && echo "delete: BLOCKED (ask for delete permission on this folder before clean)"
else
  echo "folder_writable: FAIL"
fi
