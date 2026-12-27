#!/bin/bash
# Installs the bridge on Ubuntu or Debian as a service that starts by itself and updates itself every night.
# Run as root from the unpacked server package:  bash server/install.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root"; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "Only 64-bit Intel/AMD servers are supported"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd); base=/opt/kutis-chat-bridge; conf=/etc/kutis-chat-bridge; node=24.13.1
export DEBIAN_FRONTEND=noninteractive
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT; chmod 755 "$work"

echo "== System packages"
apt-get update -q
apt-get install -yq --no-install-recommends ca-certificates curl openssl xz-utils ffmpeg culmus fonts-liberation fonts-noto-color-emoji tigervnc-standalone-server novnc
if ! command -v google-chrome >/dev/null; then
  echo "== Google Chrome"
  curl -fsSL -o "$work/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  apt-get install -yq --no-install-recommends "$work/chrome.deb"
fi

# Ubuntu's own access rule for Chrome does not mention the network, and inside a container that blocks it completely.
# This lets Chrome connect out, as on any computer. It opens no way in.
if [ -f /etc/apparmor.d/chrome ] && [ ! -e /etc/apparmor.d/local/chrome ]; then
  printf 'network inet,\nnetwork inet6,\nnetwork netlink raw,\n' > /etc/apparmor.d/local/chrome
  apparmor_parser -r /etc/apparmor.d/chrome || echo "The Chrome access rule was not loaded"
fi

mkdir -p "$base/releases" "$conf"
if [ "$("$base/node/bin/node" -v 2>/dev/null || true)" != "v$node" ]; then
  echo "== Node $node"
  f=node-v$node-linux-x64.tar.xz
  curl -fsSL -o "$work/$f" "https://nodejs.org/dist/v$node/$f"; curl -fsSL -o "$work/sums" "https://nodejs.org/dist/v$node/SHASUMS256.txt"
  (cd "$work" && grep " $f\$" sums | sha256sum -c -)
  rm -rf "$base/node"; mkdir "$base/node"; tar -xJf "$work/$f" -C "$base/node" --strip-components=1 --no-same-owner
fi

id bridge >/dev/null 2>&1 || useradd --system --home-dir /var/lib/kutis-chat-bridge --shell /usr/sbin/nologin bridge
if [ ! -f "$conf/key.pem" ]; then
  names="DNS:$(hostname),DNS:localhost,IP:127.0.0.1"; for ip in $(hostname -I); do case $ip in *:*) ;; *) names="$names,IP:$ip";; esac; done
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=$(hostname)" -addext "subjectAltName=$names" -keyout "$conf/key.pem" -out "$conf/cert.pem" 2>/dev/null
fi
chown -R root:bridge "$conf"; chmod 750 "$conf"; chmod 640 "$conf/key.pem" "$conf/cert.pem"

cat > /etc/systemd/system/kutis-chat-bridge.service <<UNIT
[Unit]
Description=KUTIS Chat Bridge
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
User=bridge
Group=bridge
ExecStart=$base/node/bin/node --disable-warning=ExperimentalWarning $base/current/src/server.js
Environment=NODE_ENV=production HOST=0.0.0.0 PORT=4720 SETUP=1 HOME=/var/lib/kutis-chat-bridge DATA_DIR=/var/lib/kutis-chat-bridge TLS_KEY=$conf/key.pem TLS_CERT=$conf/cert.pem
StateDirectory=kutis-chat-bridge
StateDirectoryMode=0700
UMask=0077
PrivateTmp=yes
ProtectSystem=full
ProtectHome=yes
Restart=always
RestartSec=5
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/kutis-chat-bridge-update.service <<UNIT
[Unit]
Description=Update KUTIS Chat Bridge
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash $base/current/server/update.sh
UNIT
cat > /etc/systemd/system/kutis-chat-bridge-update.timer <<UNIT
[Unit]
Description=Nightly update of KUTIS Chat Bridge

[Timer]
OnCalendar=*-*-* 04:00
RandomizedDelaySec=20min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable -q kutis-chat-bridge.service
bash "$here/update.sh" "${1:-}"
systemctl enable -q --now kutis-chat-bridge-update.timer
echo; echo "Ready: https://$(hostname -I | cut -d' ' -f1):4720"
