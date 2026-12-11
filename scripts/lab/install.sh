#!/bin/bash
# Install the LineLab lab as a nightly macOS job (3:00 am) for the current user.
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
NODE="$(command -v node || true)"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"; echo "Removed the nightly lab job. Data and reports stay in $LAB."; exit 0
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
if [ "${1:-}" = "--print" ]; then echo "$XML"; exit 0; fi

mkdir -p "$LAB/logs" "$HOME/Library/LaunchAgents"
echo "$XML" > "$PLIST"
plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed: runs every night at 3:00 am (a missed run happens when the Mac next wakes)."
echo "Reports:   $LAB/reports/latest.md"
echo "Run now:   launchctl kickstart gui/$(id -u)/$LABEL"
