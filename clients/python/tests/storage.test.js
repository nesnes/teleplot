// The files the Python client writes for storage (doc/storage.md), read back by the library of the page with the checks of the C++
// client (clients/cpp/tests/storage.test.js): the same scenarios, written by tests/test_storage.py (./test.sh runs it first).
const path = require('node:path');

process.env.TELEPLOT_STORAGE_OUT = path.join(process.env.TELEPLOT_PYTHON_OUT || path.join(__dirname, '..', 'build'), 'storage');
require('../../cpp/tests/storage.test.js');
