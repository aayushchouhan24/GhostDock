#!/usr/bin/env bash
# Installs or updates the panel from the unpacked bundle. Run from the bundle root.
# usage: sudo bash install.sh <public-ip> <hostname>
set -euo pipefail

ip="$1"
host="$2"
old_host="${ip//./-}.sslip.io"

command -v ffmpeg >/dev/null || apt-get install -y -qq pulseaudio pulseaudio-utils ffmpeg
command -v Xvfb >/dev/null && command -v xauth >/dev/null && command -v xdotool >/dev/null || apt-get install -y -qq --no-install-recommends xvfb xauth xdotool
# Chrome draws on the GPU and ffmpeg encodes on it
command -v nvidia-smi >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "linux-headers-$(uname -r)" nvidia-driver-595-server nvidia-utils-595-server
command -v cargo >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  python3-venv python3-pip python3-dev golang-go cargo rustc default-jdk-headless maven pkg-config libssl-dev
if ! command -v docker >/dev/null; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-buildx
fi
mkdir -p /etc/docker
if ! cmp -s system/docker-daemon.json /etc/docker/daemon.json; then
  install -m 644 system/docker-daemon.json /etc/docker/daemon.json
  systemctl restart docker
fi
install -m 755 system/deadshot-dockfw /usr/local/sbin/deadshot-dockfw
install -m 644 system/deadshot-net.conf /etc/sysctl.d/90-deadshot-net.conf
sysctl -q -p /etc/sysctl.d/90-deadshot-net.conf
if ! docker image inspect testhub-runtime >/dev/null 2>&1; then
  docker build -t testhub-runtime -f system/runtime.Dockerfile system
fi
systemctl --global disable pulseaudio.service pulseaudio.socket >/dev/null 2>&1 || true

rm -rf /opt/deadshot/panel/src /opt/deadshot/panel/public
cp -r panel/src panel/public panel/package.json /opt/deadshot/panel/
chown -R panel:panel /opt/deadshot/panel
(cd /opt/deadshot/panel && sudo -u panel -H npm install --omit=dev --no-audit --no-fund)

# panel owns app metadata; apprunner owns only each app's code folder
chown panel:apprunner /opt/deadshot/apps
chmod 755 /opt/deadshot/apps /opt/deadshot/uploads
chmod 700 /var/lib/deadshot

install -m 755 system/deadshot-release /usr/local/sbin/deadshot-release
mkdir -p /etc/opt/chrome/policies/managed
install -m 644 system/chrome-policy.json /etc/opt/chrome/policies/managed/testhub.json
# Restarting Chrome closes the session's tabs for a moment, so only do it when its setup changed
chrome_changed=0
for unit in deadshot-audio.service deadshot-display.service deadshot-chrome.service; do
  cmp -s "system/$unit" "/etc/systemd/system/$unit" || chrome_changed=1
done
install -m 644 system/deadshot-audio.service system/deadshot-display.service system/deadshot-chrome.service system/deadshot-panel.service 'system/deadshot-app@.service' 'system/deadshot-dock@.service' system/deadshot-dockfw.service /etc/systemd/system/
visudo -cf system/deadshot.sudoers
install -m 440 system/deadshot.sudoers /etc/sudoers.d/deadshot

if [ ! -f /etc/deadshot/panel.env ]; then
  umask 077
  printf 'PANEL_HOST=%s\n' "$host" > /etc/deadshot/panel.env
  chown root:panel /etc/deadshot/panel.env
  chmod 640 /etc/deadshot/panel.env
fi
sed -i "s/^PANEL_HOST=.*/PANEL_HOST=$host/" /etc/deadshot/panel.env
sed -i '/^PANEL_TOKEN=/d' /etc/deadshot/panel.env
grep -q '^SECRET_KEY=' /etc/deadshot/panel.env || echo "SECRET_KEY=$(openssl rand -hex 32)" >> /etc/deadshot/panel.env
sed -i '/^ADMIN_GITHUB_ID=/d' /etc/deadshot/panel.env

sed -e "s/__OLD_HOST__/$old_host/g" -e "s/__HOST__/$host/g" -e "s/__IP__/$ip/g" system/Caddyfile > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

systemctl daemon-reload
systemctl enable --now deadshot-audio deadshot-display deadshot-chrome deadshot-dockfw
systemctl restart deadshot-dockfw
if [ "$chrome_changed" = 1 ]; then
  systemctl restart deadshot-audio
  systemctl restart deadshot-display
  systemctl restart deadshot-chrome
  sleep 2
fi
systemctl enable deadshot-panel
systemctl restart deadshot-panel
systemctl reload caddy || systemctl restart caddy
echo "installed: https://$host"
