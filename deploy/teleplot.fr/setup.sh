#!/bin/sh
# Prepares the droplet for Teleplot V2 and switches teleplot.fr to it, once, as root (doc/online.md "The droplet"):
#   sh setup.sh "<public SSH key of the CI>" [release tag, default v2.0.0-beta.27]
# 1. the release's Linux executable downloaded and checked first (nothing is stopped if it does not run here)
# 2. a user "teleplot" that runs the server (ports 80 / 443 by a capability, not root), its folders; a user "deploy" for the CI (it
#    may only put a release in /opt/teleplot and restart the service)
# 3. the certificate of teleplot.fr readable by "teleplot", kept so at each renewal
# 4. Teleplot V1 stopped (pm2: its processes deleted, the empty list saved; its files stay) and V2 started at once: a few seconds
#    without the site
# 5. the renewals of the certificate moved to the server (certbot --webroot, renewed once now to write it; V1's pm2 hooks dropped),
#    checked with a dry run
# It can be run again: each step checks what is there.
set -e
CI_KEY="$1"
TAG="${2:-v2.0.0-beta.27}"
DOMAIN="${DOMAIN:-teleplot.fr}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Run it as root"; exit 1; }
[ -d "/etc/letsencrypt/live/$DOMAIN" ] || { echo "No certificate in /etc/letsencrypt/live/$DOMAIN"; exit 1; }

echo "== 1. Teleplot $TAG"
mkdir -p "/opt/teleplot/releases/$TAG"
if [ ! -x "/opt/teleplot/releases/$TAG/teleplot" ]; then
    curl -fsSL -o "/opt/teleplot/releases/$TAG/teleplot" "https://github.com/nesnes/teleplot/releases/download/$TAG/teleplot-linux-x64"
    chmod 755 "/opt/teleplot/releases/$TAG/teleplot"
fi
"/opt/teleplot/releases/$TAG/teleplot" --version > /dev/null || { echo "The executable does not run on this machine: nothing was changed"; exit 1; }
echo "It runs here (version $("/opt/teleplot/releases/$TAG/teleplot" --version))"

echo "== 2. Users and folders"
id teleplot > /dev/null 2>&1 || useradd --system --home-dir /var/lib/teleplot --shell /usr/sbin/nologin teleplot
id deploy > /dev/null 2>&1 || useradd --create-home --shell /bin/sh deploy
mkdir -p /var/lib/teleplot/acme/.well-known/acme-challenge
chown -R teleplot:teleplot /var/lib/teleplot
[ -e /opt/teleplot/current ] || ln -s "releases/$TAG" /opt/teleplot/current
chown -R deploy:deploy /opt/teleplot
chown -h deploy:deploy /opt/teleplot/current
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
visudo -cf /etc/sudoers.d/teleplot-deploy > /dev/null

echo "== 3. Certificate of $DOMAIN readable by teleplot"
mkdir -p /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh <<'HOOK'
#!/bin/sh
# The server reads the certificate again by itself (every 12 h): it only needs to be allowed to read it
chgrp -R teleplot /etc/letsencrypt/live /etc/letsencrypt/archive
chmod -R g+rX /etc/letsencrypt/live /etc/letsencrypt/archive
HOOK
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh
sh /etc/letsencrypt/renewal-hooks/deploy/teleplot.sh

echo "== 4. V1 stopped, V2 started"
install -m 644 "$HERE/teleplot.service" /etc/systemd/system/teleplot.service
systemctl daemon-reload
systemctl enable teleplot > /dev/null
if command -v pm2 > /dev/null 2>&1; then
    pm2 list || true
    pm2 delete all > /dev/null 2>&1 || true
    pm2 save --force > /dev/null 2>&1 || true
    echo "pm2: V1 stopped (its files are kept: to put it back, start it again with pm2 and stop teleplot)"
fi
systemctl restart teleplot
ok=""
for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 1
    if curl -fsS -o /dev/null --max-time 5 "https://$DOMAIN/"; then ok=1; break; fi
done
if [ -z "$ok" ]; then
    echo "Teleplot V2 does not answer on https://$DOMAIN/: its log"
    journalctl -u teleplot -n 30 --no-pager || true
    exit 1
fi
echo "Teleplot V2 runs on https://$DOMAIN/"

echo "== 5. Renewals of the certificate through the server"
certbot certonly --webroot -w /var/lib/teleplot/acme --cert-name "$DOMAIN" -d "$DOMAIN" --force-renewal --non-interactive
# (V1's hooks stopped and started pm2 around a standalone renewal: not wanted any more)
sed -i '/^\(pre_hook\|post_hook\|renew_hook\) = pm2/d' "/etc/letsencrypt/renewal/$DOMAIN.conf"
grep -q "^authenticator = webroot" "/etc/letsencrypt/renewal/$DOMAIN.conf" || { echo "The renewal of $DOMAIN is not set to webroot: check /etc/letsencrypt/renewal/$DOMAIN.conf"; exit 1; }
certbot renew --cert-name "$DOMAIN" --dry-run
echo
echo "Done: teleplot.fr is Teleplot V2 ($TAG); the CI deploys the next releases."
