#!/bin/sh
# One-time setup, run on the Mac (not in the VM): sh scripts/mac/install-keep-awake.sh
# Installs a launchd agent that runs "caffeinate -dims -t 7200" whenever
# data/keep-awake.request changes. It runs nothing else and never reads the file.
# Remove: launchctl bootout gui/$(id -u)/com.gnp.keepawake; rm ~/Library/LaunchAgents/com.gnp.keepawake.plist
set -eu
REPO=$(cd "$(dirname "$0")/../.." && pwd)
PLIST="$HOME/Library/LaunchAgents/com.gnp.keepawake.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$REPO/data"
touch "$REPO/data/keep-awake.request"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.gnp.keepawake</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string><string>-c</string>
    <string>/usr/bin/caffeinate -dims -t 7200 &amp; /bin/date &gt; "$REPO/data/keep-awake.status"</string>
  </array>
  <key>WatchPaths</key><array><string>$REPO/data/keep-awake.request</string></array>
  <key>AbandonProcessGroup</key><true/>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)/com.gnp.keepawake" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 2
date > "$REPO/data/keep-awake.request"
echo "Installed. The Mac stays awake for the next 2 hours."
