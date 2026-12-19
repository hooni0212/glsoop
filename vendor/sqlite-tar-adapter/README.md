# SQLite installer tar adapter

sqlite3 6.0.1 calls `tar.extract({sync: true})` while unpacking its bundled
SQLite source. tar 8 removed that option and now exposes `extractSync`.
This small adapter changes only that dispatch and delegates all parsing,
validation and extraction to the unmodified `tar-modern` alias of tar 8.1.10.
It also passes tar 8's async API through for node-gyp 13.

The root dependency and `$` override make npm pack this local module into the
`tar` dependency slot. Keep `install-links=true` in the project's `.npmrc`
and copy `vendor/` and `.npmrc` into a fresh install/build context.

Use a supported Node release: 22.22.2+, 24.15.0+, or 26+.
Run `node scripts/verify-sqlite-install.cjs` after `npm ci`; it exercises
sqlite3's real source extractor and a database round-trip. CI runs this check.
The source-build fallback was also tested with node-gyp 13.2.0 on macOS arm64.

This is an installation compatibility adapter, not a fork of tar or SQLite.
Do not lower audit thresholds or reintroduce tar 7 to bypass build failures.
