// Check the actual bundled-source extractor, not only a prebuilt .node binary.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sqlite3 = require('sqlite3');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'glsoop-sqlite-extract-'));
try {
  const deps = path.join(path.dirname(require.resolve('sqlite3/package.json')), 'deps');
  const archive = fs.readdirSync(deps).find(name => /^sqlite-autoconf-.*\.tar\.gz$/.test(name));
  if (!archive) throw new Error('Bundled SQLite source archive missing');
  execFileSync(process.execPath, [path.join(deps, 'extract.js'), path.join(deps, archive), directory]);
  const source = path.join(directory, archive.replace(/\.tar\.gz$/, ''));
  if (!fs.existsSync(path.join(source, 'sqlite3.c')) || fs.existsSync(path.join(source, 'VERSION'))) {
    throw new Error('SQLite synchronous extraction/version cleanup failed');
  }
} finally { fs.rmSync(directory, { recursive: true, force: true }); }

const db = new sqlite3.Database(':memory:');
db.serialize(() => {
  db.run('CREATE TABLE sample(value TEXT NOT NULL)');
  db.run('INSERT INTO sample VALUES (?)', ['검증']);
  db.get('SELECT value FROM sample', (error, row) => {
    if (error || row?.value !== '검증') throw error || new Error('SQLite round-trip failed');
    db.close();
    console.log('SQLite source extractor and database round-trip OK.');
  });
});
