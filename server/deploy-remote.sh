#!/usr/bin/env bash
# Runs on the instance: unpacks the uploaded bundle and installs it.
set -uo pipefail

host="${1:?usage: bash deploy-remote.sh <panel-hostname>}"

rm -rf /tmp/bundle
mkdir /tmp/bundle
tar -xzf /tmp/bundle.tgz -C /tmp/bundle
cd /tmp/bundle
find . -type f \( -name '*.sh' -o -name '*.service' -o -name 'deadshot-release' -o -name '*.sudoers' -o -name Caddyfile \) -exec sed -i 's/\r$//' {} +

sudo bash install.sh "$(curl -s https://checkip.amazonaws.com)" "$host" > /tmp/install.log 2>&1
echo "install exit=$?"
grep -v 'npm notice' /tmp/install.log | tail -8

sleep 3
echo '--- services'
systemctl is-active docker deadshot-dockfw deadshot-audio deadshot-display deadshot-chrome deadshot-panel caddy
echo '--- panel log'
sudo journalctl -u deadshot-panel -n 6 --no-pager -o cat | cut -c1-200
echo '--- audio log'
sudo journalctl -u deadshot-audio -n 4 --no-pager -o cat | cut -c1-200
echo '--- sudo checks'
sudo -u panel sudo -n -H -u apprunner /usr/bin/env bash -lc 'id -un; echo HOME=$HOME'
sudo -u panel sudo -n /usr/local/sbin/deadshot-release bogus x
echo "bogus action rc=$?"
sudo -u panel sudo -n /usr/bin/id && echo 'PANEL HAS ROOT: BAD' || echo 'panel cannot run other root commands: good'
