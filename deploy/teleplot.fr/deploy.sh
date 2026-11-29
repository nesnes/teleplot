#!/bin/sh
# Puts a release of Teleplot on the droplet and restarts it (run by the CI as the user "deploy", doc/online.md):
#   sh deploy.sh <tag> <path of teleplot-linux-x64>
# The release goes in /opt/teleplot/releases/<tag>, "current" points to it; when the server does not come back, the previous one is put
# back. The three latest releases are kept.
set -e
TAG="$1"
BINARY="$2"
[ -n "$TAG" ] && [ -f "$BINARY" ] || { echo "Usage: deploy.sh <tag> <executable>"; exit 2; }
cd /opt/teleplot
PREVIOUS="$(readlink current 2>/dev/null || true)"
mkdir -p "releases/$TAG"
install -m 755 "$BINARY" "releases/$TAG/teleplot"
"releases/$TAG/teleplot" --version > /dev/null || { echo "The executable does not run on this machine"; exit 1; }
ln -sfn "releases/$TAG" current.new && mv -T current.new current
sudo /usr/bin/systemctl restart teleplot
ok=""
for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 1
    if sudo /usr/bin/systemctl is-active teleplot > /dev/null && curl -fsS -o /dev/null --max-time 5 https://teleplot.fr/; then ok=1; break; fi
done
if [ -z "$ok" ]; then
    echo "Teleplot $TAG did not come back: last lines of its log"
    sudo /usr/bin/journalctl -u teleplot -n 30 --no-pager || true
    if [ -n "$PREVIOUS" ]; then
        echo "Putting back $PREVIOUS"
        ln -sfn "$PREVIOUS" current.new && mv -T current.new current
        sudo /usr/bin/systemctl restart teleplot
    fi
    exit 1
fi
echo "Teleplot $TAG runs on https://teleplot.fr"
ls -1dt releases/* | tail -n +4 | xargs -r rm -rf
