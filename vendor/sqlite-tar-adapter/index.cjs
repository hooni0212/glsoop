'use strict';

const tar = require('tar-modern');

// sqlite3 6.0.1's bundled-source installer is the only legacy caller. tar 8
// removed `sync: true`; dispatch explicitly so extraction completes before
// sqlite3 removes VERSION and compiles. All parsing and path protections stay
// in the unmodified, patched upstream package.
module.exports = {
  ...tar,
  extract(options, files) {
    const { sync, ...modernOptions } = options || {};
    return sync === true ? tar.extractSync(modernOptions, files) : tar.extract(modernOptions, files);
  },
};
