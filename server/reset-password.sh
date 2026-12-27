#!/bin/bash
# Forgets the password of the bridge's screen. The next visitor chooses a new one; connections and settings stay.
set -euo pipefail
runuser -u bridge -- /opt/kutis-chat-bridge/node/bin/node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); new DatabaseSync("/var/lib/kutis-chat-bridge/bridge.db").exec("DELETE FROM kv WHERE key=\x27admin\x27")'
systemctl restart kutis-chat-bridge.service
echo "Done. Open the bridge's screen now and choose a new password."
