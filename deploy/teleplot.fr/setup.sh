#!/bin/sh
# Prepares the droplet for Teleplot V2, once, as root (doc/online.md "The droplet"):
#   sh setup.sh "<public SSH key of the CI>"
# - stops Teleplot V1 (its Docker container on ports 80 / 443 and the UDP range)
# - a user "teleplot" that runs the server (ports 80 / 443 by a capability, not root), its folders
# - a user "deploy" for the CI: it may only put a release in /opt/teleplot and restart the service (sudoers)
# - the certificate of teleplot.fr readable by "teleplot", kept so at each renewal; renewals through the server (certbot --webroot)
# - the firewall (ufw, when it is active): 80, 443 TCP and the UDP ports of the sessions
# It can be run again: each step checks what is there.
set -e
CI_KEY="$1"
DOMAIN="${DOMAIN:-teleplot.fr}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run it as root"; exit 1; }

echo "== Teleplot V1"
if command -v docker > /dev/null 2>&1; then
    for c in $(docker ps -q --filter publish=443 --filter publish=80); do
        echo "Stopping container $c ($(docker inspect -f '{{.Name}}' "$c"))"
        docker update --restart=no "$c" > /dev/null
        docker stop "$c" > /dev/null
    done
fi

echo "== Users and folders"
id teleplot > /dev/null 2>&1 || useradd --system --home-dir /var/lib/teleplot --shell /usr/sbin/nologin teleplot
id deploy > /dev/null 2>&1 || useradd --create-home --shell /bin/sh deploy
mkdir -p /opt/teleplot/releases /var/lib/teleplot/acme/.well-known/acme-challenge
chown -R deploy:deploy /opt/teleplot
chown -R teleplot:teleplot /var/lib/teleplot
if [ -n "$CI_KEY" ]; then
    mkdir -p /home/deploy/.ssh
    grep -qxF "$CI_KEY" /home/deploy/.ssh/authorized_keys 2>/dev/null || echo "$CI_KEY" >> /home/deploy/.ssh/authorized_keys
    chown -R deploy:deploy /home/deploy/.ssh
    chmod 700 /home/deploy/.ssh
    chmod 600 /home/deploy/.ssh/authorized_keys
fi
cat > /etc/sudoers.d/teleplot-deploy <<'SUDO'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart teleplot, /usr/bin/systemctl is-active teleplot, /usr/bin/journalctl -u teleplot *
SUDO
chmod 440 /etc/sudoers.d/teleplot-deploy

echo "== Certificate of $DOMAIN"
[ -d "/etc/letsencrypt/live/$DOMAIN" ] || { echo "No certificate in /etc/letsencrypt/live/$DOMAIN: get one first (certbot certonly --standalone -d $DOMAIN), then run this again"; exit 1; }
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh <<'HOOK'
#!/bin/sh
# The server reads the certificate again by itself (every 12 h): it only needs to be allowed to read it
chgrp -R teleplot /etc/letsencrypt/live /etc/letsencrypt/archive
chmod -R g+rX /etc/letsencrypt/live /etc/letsencrypt/archive
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh
sh /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh

echo "== Service"
install -m 644 "$HERE/teleplot.service" /etc/systemd/system/teleplot.service
systemctl daemon-reload
systemctl enable teleplot > /dev/null
if [ -x /opt/teleplot/current/teleplot ]; then systemctl restart teleplot; else echo "No release yet: the CI's first deploy starts it"; fi

echo "== Firewall"
if command -v ufw > /dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    ufw allow 80/tcp > /dev/null; ufw allow 443/tcp > /dev/null; ufw allow 20000:29999/udp > /dev/null
    echo "ufw: 80, 443 TCP and 20000-29999 UDP allowed"
fi

cat <<NEXT

Done. Once Teleplot runs (after the first deploy), switch the renewals of the certificate to the server (it answers the challenges on
port 80), once:
    certbot certonly --webroot -w /var/lib/teleplot/acme --cert-name $DOMAIN -d $DOMAIN --keep-until-expiring
Check them with: certbot renew --dry-run
NEXT
