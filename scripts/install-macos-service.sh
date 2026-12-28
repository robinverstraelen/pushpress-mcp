#!/bin/bash
# Install or update pushpress-mcp as a login service on this Mac.
# It runs a copy outside this checkout, so repo changes go live only when you rerun this script.
# Settings and credentials come from ~/.config/pushpress-mcp/server.env (see .env.example).
set -euo pipefail

label=local.pushpress-mcp
env_file="$HOME/.config/pushpress-mcp/server.env"
app_dir="$HOME/.local/share/pushpress-mcp"
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/pushpress-mcp.log"
node=$(command -v node)

[[ -f $env_file ]] || { echo "Create $env_file first. See .env.example." >&2; exit 1; }
chmod 600 "$env_file"

cd "$(dirname "$0")/.."
pack_dir=$(mktemp -d)
trap 'rm -rf "$pack_dir"' EXIT
npm pack --silent --pack-destination "$pack_dir" >/dev/null
mkdir -p "$app_dir" "$(dirname "$plist")"
npm install --silent --no-audit --no-fund --omit=dev --prefix "$app_dir" "$pack_dir"/*.tgz

cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$node</string>
    <string>--env-file=$env_file</string>
    <string>$app_dir/node_modules/pushpress-mcp/dist/main.js</string>
    <string>http</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict>
</plist>
PLIST
plutil -lint -s "$plist"

domain="gui/$(id -u)"
launchctl bootout "$domain/$label" 2>/dev/null || true
# bootout returns before the old process is gone, and bootstrap fails until it is.
for _ in {1..20}; do launchctl bootstrap "$domain" "$plist" 2>/dev/null && break; sleep 0.5; done

port=$(sed -n 's/^PORT=//p' "$env_file")
for _ in {1..20}; do
  curl -fs "http://127.0.0.1:${port:-8787}/healthz" >/dev/null && { echo "Running. Log: $log"; exit 0; }
  sleep 0.5
done
echo "The service did not start. See $log" >&2
exit 1
