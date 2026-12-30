#!/bin/bash
# Gives the bridge a secure address inside a private Tailscale network, so a phone can open the messages
# screen from anywhere and get notifications. Nothing is opened to the internet: only devices signed in to
# the same Tailscale account reach it.
#   bash /opt/kutis-chat-bridge/current/server/tailscale.sh [name] [private|public]
# private (the default): the whole bridge, for devices of the same Tailscale account only.
# public: the messages screen alone is opened to the internet (Tailscale Funnel), guarded by the bridge's password,
#         so a phone needs no Tailscale app. The settings stay inside the private network, on port 8443.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
NAME="${1:-chat-bridge}"; MODE="${2:-private}"; PORT="$(sed -n 's/.*[ =]PORT=\([0-9]*\).*/\1/p' /etc/systemd/system/kutis-chat-bridge.service 2>/dev/null | head -1)"; PORT="${PORT:-4720}"

if ! command -v tailscale >/dev/null; then
  echo "== Installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | sh
fi
# A container has no tunnel device unless its host hands one over. Without it Tailscale runs inside its own
# process, which is enough for people to reach this machine, and nothing on the host has to change.
if [ ! -c /dev/net/tun ] && ! grep -qs 'userspace-networking' /etc/default/tailscaled; then
  touch /etc/default/tailscaled; sed -i '/^FLAGS=/d' /etc/default/tailscaled; echo 'FLAGS="--tun=userspace-networking"' >> /etc/default/tailscaled
  systemctl restart tailscaled
fi
systemctl enable --now tailscaled >/dev/null 2>&1 || true

if ! tailscale status >/dev/null 2>&1; then
  echo "== Open the link that appears below and sign in to your Tailscale account (waiting up to 10 minutes)"
  timeout 600 tailscale up --hostname="$NAME" || { echo "Nobody signed in. Run this script again when ready." >&2; exit 1; }
fi
HOST="$(tailscale status --json | sed -n 's/.*"DNSName": *"\([^"]*[^."]\)\.\{0,1\}".*/\1/p' | head -1)"
if [ "$MODE" = public ]; then
  # the bridge answers on the next port with the messages screen alone: only that port is shown to the world
  echo "== Opening the messages screen to the internet"
  echo "   (if a link appears here, open it and allow Funnel for your Tailscale network, then wait)"
  tailscale serve --https=443 off >/dev/null 2>&1 || true
  timeout 600 tailscale funnel --bg "https+insecure://127.0.0.1:$((PORT + 1))" || { echo "The address was not opened. In the Tailscale admin console allow Funnel and HTTPS Certificates, then run this script again." >&2; exit 1; }
  timeout 120 tailscale serve --bg --https=8443 "https+insecure://127.0.0.1:$PORT" || echo "The private address of the settings was not set." >&2
  echo
  echo "Done. From any phone, with the bridge's password:"
  echo "  https://$HOST/m          (messages, open to the internet)"
  echo "Only inside your Tailscale network:"
  echo "  https://$HOST:8443/      (settings)"
  exit 0
fi
echo "== Giving the bridge its secure address"
echo "   (if a link appears here, open it and turn on HTTPS for your Tailscale network, then wait)"
tailscale funnel --https=443 off >/dev/null 2>&1 || true
timeout 600 tailscale serve --bg "https+insecure://127.0.0.1:$PORT" || { echo "The address was not set. In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS Certificates, then run this script again." >&2; exit 1; }
echo
echo "Done. With Tailscale on in the phone, the bridge is at:"
echo "  https://$HOST/     (settings)"
echo "  https://$HOST/m    (messages)"
