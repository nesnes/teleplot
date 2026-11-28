#!/bin/sh
# Builds the VS Code extension: teleplot-<version>.vsix in this folder (doc/vscode.md "Build, tests, release").
# The webapp (with the library built), the relay of the server and the license are copied in, serialport is installed (its
# binaries for every system come with it: one VSIX for all), then @vscode/vsce packages it (through npx: nothing kept).
# Optional argument: the git ref the pictures of the README are taken from on GitHub (default: teleplot2).
set -e
cd "$(dirname "$0")"
REF="${1:-teleplot2}"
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
