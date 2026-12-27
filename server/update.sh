#!/bin/bash
# Brings the bridge to the latest published version and keeps the previous one: if the new one does not start, it goes back.
# With a file name it installs that package instead of the published one.
set -euo pipefail
repo=kuti277/kutis-chat-bridge; base=/opt/kutis-chat-bridge; asset=kutis-chat-bridge-server.tar.gz
export PATH="$base/node/bin:$PATH"
exec 9>/run/kutis-chat-bridge-update.lock; flock -n 9 || { echo "Another update is running"; exit 0; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
healthy() { for _ in $(seq 40); do curl -fsk -m 3 https://127.0.0.1:4720/health >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

if [ -n "${1:-}" ]; then cp "$1" "$work/$asset"
else
  # the browser is updated here too, because an old one is unsafe and Google stops accepting it
  before=$(google-chrome --version 2>/dev/null || true)
  apt-get update -q >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -yq --only-upgrade google-chrome-stable >/dev/null 2>&1 || echo "Chrome was not updated this time"
  [ "$before" = "$(google-chrome --version 2>/dev/null || true)" ] || { echo "Chrome updated"; systemctl try-restart kutis-chat-bridge.service; }
  curl -fsSL -o "$work/release.json" "https://api.github.com/repos/$repo/releases/latest"
  read -r tag url sum < <(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1])),a=r.assets.find((x)=>x.name===process.argv[2]);console.log(r.tag_name,a?.browser_download_url||"-",(a?.digest||"-").replace("sha256:",""))' "$work/release.json" "$asset")
  now=$(cat "$base/current/VERSION" 2>/dev/null || echo 0)
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "$url" != - ] && [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || { echo "No server package in the latest release"; exit 0; }
  if [ "${tag#v}" = "$now" ] || [ "$(printf '%s\n%s\n' "${tag#v}" "$now" | sort -V | tail -1)" = "$now" ]; then echo "Up to date: $now"; exit 0; fi
  [ "$(cat "$base/failed" 2>/dev/null || true)" != "$tag" ] || { echo "$tag did not start last time, waiting for the next version"; exit 0; }
  curl -fsSL -o "$work/$asset" "$url"; echo "$sum  $work/$asset" | sha256sum -c - >/dev/null
fi

mkdir "$work/app"; tar -xzf "$work/$asset" -C "$work/app" --no-same-owner
version=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).version' "$work/app/package.json"); [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
echo "$version" > "$work/app/VERSION"
(cd "$work/app" && HOME="$work" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
old=$(readlink "$base/current" || true); new="$base/releases/$version-$(date +%s)"
chown -R root:root "$work/app"; chmod -R u=rwX,go=rX "$work/app"; mv "$work/app" "$new"
ln -sfn "$new" "$base/current.new"; mv -T "$base/current.new" "$base/current"
systemctl restart kutis-chat-bridge.service
if healthy; then rm -f "$base/failed"; echo "Installed: $version"
else
  echo "Version $version did not start"; echo "v$version" > "$base/failed"
  [ -n "$old" ] || exit 1
  ln -sfn "$old" "$base/current.new"; mv -T "$base/current.new" "$base/current"; systemctl restart kutis-chat-bridge.service; rm -rf "$new"; exit 1
fi
for d in "$base"/releases/*; do [ "$d" = "$new" ] || [ "$d" = "$old" ] || rm -rf "$d"; done
