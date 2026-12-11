#!/bin/bash
# Install the LineLab lab for the current user:
#   - a nightly job (3:00 am) that collects results, re-tunes the models and writes a report
#   - the dashboard, always running at http://localhost:4321 (this Mac only)
#   - "LineLab Lab" in ~/Applications, which opens the dashboard
#   - the game-day injury watcher, every 10 minutes (scripts/watch.js; idle before 11am ET)
#   bash scripts/lab/install.sh              install / update
#   bash scripts/lab/install.sh --uninstall  remove
#   bash scripts/lab/install.sh --print      show the job file without installing
# Optional: wake the Mac at 2:55 am even when asleep (asks for your password; replaces any other
# "pmset repeat" schedule):  sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
LAB="${LAB_DIR:-$HOME/LineLab-lab}"
LABEL="com.linelab.lab"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DLABEL="com.linelab.lab.dashboard"
DPLIST="$HOME/Library/LaunchAgents/$DLABEL.plist"
APP="$HOME/Applications/LineLab Lab.app"
WLABEL="com.linelab.watch"
WPLIST="$HOME/Library/LaunchAgents/$WLABEL.plist"
NODE="$(command -v node || true)"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootout "gui/$(id -u)/$DLABEL" 2>/dev/null || true
  launchctl bootout "gui/$(id -u)/$WLABEL" 2>/dev/null || true
  rm -rf "$PLIST" "$DPLIST" "$WPLIST" "$APP"; echo "Removed the nightly job, the dashboard, the injury watcher and the app. Data and reports stay in $LAB."; exit 0
fi
[ -n "$NODE" ] || { echo "Node.js not found. Install Node 20+ first (https://nodejs.org)."; exit 1; }
"$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' || { echo "Node 20+ needed (found $("$NODE" -v))."; exit 1; }
grep -q '^PANDASCORE_TOKEN=' "$REPO/.env" 2>/dev/null || echo "Note: no PANDASCORE_TOKEN in $REPO/.env, so esports data won't update."

XML="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$REPO/scripts/lab/nightly.js</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict><key>LAB_DIR</key><string>$LAB</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$LAB/logs/nightly.log</string>
  <key>StandardErrorPath</key><string>$LAB/logs/nightly.log</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict></plist>"
DXML="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
  <key>Label</key><string>$DLABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$REPO/scripts/lab/dashboard.js</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict><key>LAB_DIR</key><string>$LAB</string><key>PATH</key><string>$(dirname "$NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LAB/logs/dashboard.log</string>
  <key>StandardErrorPath</key><string>$LAB/logs/dashboard.log</string>
</dict></plist>"
WXML="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\"><dict>
  <key>Label</key><string>$WLABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$REPO/scripts/watch.js</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict><key>LAB_DIR</key><string>$LAB</string></dict>
  <key>StartInterval</key><integer>600</integer>
  <key>StandardOutPath</key><string>$LAB/logs/watch.log</string>
  <key>StandardErrorPath</key><string>$LAB/logs/watch.log</string>
</dict></plist>"
if [ "${1:-}" = "--print" ]; then echo "$XML"; echo "$DXML"; echo "$WXML"; exit 0; fi
if ! grep -q '^WATCH_SECRET=' "$REPO/.env" 2>/dev/null; then
  echo "Note: WATCH_SECRET isn't in $REPO/.env, so the injury watcher can't reach the site yet. Copy it from the Mac it was set up on."
fi

mkdir -p "$LAB/logs" "$HOME/Library/LaunchAgents"
echo "$XML" > "$PLIST"
plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "$DXML" > "$DPLIST"
plutil -lint "$DPLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$DLABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DPLIST"
mkdir -p "$HOME/Applications"; rm -rf "$APP"
osacompile -o "$APP" -e 'open location "http://localhost:4321"' >/dev/null
echo "$WXML" > "$WPLIST"
plutil -lint "$WPLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$WLABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$WPLIST"
echo "Installed: runs every night at 3:00 am (a missed run happens when the Mac next wakes)."
echo "Injury watcher: every 10 minutes from 11am ET on game days (log: $LAB/logs/watch.log)"
echo "Dashboard: http://localhost:4321  (or open \"LineLab Lab\" in ~/Applications)"
echo "Reports:   $LAB/reports/latest.md"
echo "Run now:   launchctl kickstart gui/$(id -u)/$LABEL"
