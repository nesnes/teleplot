#!/bin/sh
# Builds the VS Code extension: teleplot-<version>.vsix in this folder (doc/vscode.md "Build, tests, release").
# The webapp (with the library built), the relay of the server and the license are copied in, serialport is installed (its
# binaries for every system come with it: one VSIX for all), then @vscode/vsce packages it (through npx: nothing kept).
# Optional argument: the git ref the pictures of the README are taken from on GitHub (default: teleplot2). When it is a tag v2.x.y[-suffix]
# (a release), it is also the version of the extension: v2.0.1 -> 2.0.1 (the Marketplace), v2.0.0-beta.27 -> 2.0.0-beta.27 (a VSIX of a
# GitHub release only: the Marketplace takes no suffix, the CI does not publish those). Otherwise, the version of package.json.
set -e
cd "$(dirname "$0")"
REF="${1:-teleplot2}"
VERSION="$(printf '%s' "$REF" | sed -n 's/^v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\(-[0-9A-Za-z.-]*\)\{0,1\}\)$/\1/p')"
if [ -n "$VERSION" ]; then
    # package.json gets the version for the packaging, and is put back as it was afterwards
    cp package.json package.json.orig
    trap 'mv -f package.json.orig package.json' EXIT
    node -e 'const fs = require("fs"); const p = JSON.parse(fs.readFileSync("package.json", "utf8")); p.version = process.argv[1]; fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");' "$VERSION"
    echo "Version $VERSION (from $REF)"
fi
(cd ../teleplot-js && bash build.sh > /dev/null)
rm -rf webapp server
mkdir -p webapp server
cp -r ../webapp/. webapp/
rm -rf webapp/tests webapp/tools webapp/test.sh webapp/README.md
cp ../server/relay.js server/
cp ../../LICENSE.txt LICENSE.txt
npm ci --omit=dev --no-audit --no-fund
npx --yes @vscode/vsce@4.1.1 package --baseContentUrl "https://github.com/nesnes/teleplot/blob/$REF/packages/vscode" --baseImagesUrl "https://raw.githubusercontent.com/nesnes/teleplot/$REF/packages/vscode"
ls -l *.vsix
