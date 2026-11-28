#!/bin/sh
# Runs the tests of the VS Code extension (needs its dependencies: npm ci, and the library built). Optional argument: regex selecting tests
cd "$(dirname "$0")" && exec node tests/run.js "$@"
