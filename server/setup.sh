#!/usr/bin/env bash
# Provisions the instance: Chrome, Node, Caddy, swap, service users.
# Safe to re-run.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

# Builds on a 4 GB box run out of memory without swap
if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update -y
apt-get install -y curl unzip ca-certificates gnupg iptables build-essential git \
  fonts-liberation fonts-noto-core fonts-noto-color-emoji fonts-noto-cjk

# Google Chrome (Ubuntu's chromium package is a snap, which does not suit a service)
if ! command -v google-chrome >/dev/null; then
  curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  apt-get install -y /tmp/chrome.deb
  rm -f /tmp/chrome.deb
fi

# Node 22 LTS
if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
npm install -g pnpm yarn serve

# Caddy
if ! command -v caddy >/dev/null; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

# panel  = control server and Chrome; apprunner = uploaded projects, no sudo
id panel >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/panel --shell /usr/sbin/nologin panel
id apprunner >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/apprunner --shell /bin/bash apprunner

mkdir -p /opt/deadshot/panel /opt/deadshot/apps /opt/deadshot/uploads /var/lib/deadshot/chrome-profile /etc/deadshot
chown -R panel:panel /opt/deadshot/panel /opt/deadshot/uploads /var/lib/deadshot
chown apprunner:panel /opt/deadshot/apps
chmod 2775 /opt/deadshot/apps

echo "setup done: $(node -v), $(google-chrome --version), $(caddy version | cut -d' ' -f1)"
