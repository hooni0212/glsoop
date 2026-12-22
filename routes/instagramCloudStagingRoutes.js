'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const sharp = require('sharp');

const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const IMAGE = /^(?:0[1-9]|10)\.jpg$/;
const API_KEY = /^[a-f0-9]{64}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const TTL_MS = 60 * 60 * 1000;
const MAX_PACKAGES = 8;
const API_PATH = '/api/ig-cloud-staging/:token/images/:filename';
const PUBLIC_PATH = '/ig-cloud-staging/:token/images/:filename';

function privateHeaders(req, res, next) {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0, s-maxage=0',
    'CDN-Cache-Control': 'no-store',
    'Cloudflare-CDN-Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Content-Type-Options': 'nosniff',
  });
  next();
}

function createRouter({
  key = process.env.IG_CLOUD_STAGING_API_KEY || '',
  root = path.join(os.tmpdir(), 'glsoop-ig-cloud-staging-v1'),
  now = Date.now,
  cleanupIntervalMs = 10 * 60 * 1000,
} = {}) {
  const router = express.Router();
  const enabled = API_KEY.test(key);
  const base = path.resolve(root);
  const keyBytes = Buffer.from(key);
  let mutating = false;
  let windowStarted = 0;
  let writeCalls = 0;

  async function ensureRoot() {
    await fs.mkdir(base, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(base);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new Error('Cloud staging root is not a private directory');
    }
  }

  async function packageStat(token) {
    try {
      const p = path.join(base, token);
      const stat = await fs.lstat(p);
      return stat.isDirectory() && !stat.isSymbolicLink() ? stat : null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function prune() {
    await ensureRoot();
    const entries = await fs.readdir(base, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (!TOKEN.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
      const stat = await packageStat(entry.name);
      if (!stat) continue;
      if (now() - stat.mtimeMs >= TTL_MS) await fs.rm(path.join(base, entry.name), { recursive: true, force: true });
      else count += 1;
    }
    return count;
  }

  function authenticate(req, res, next) {
    if (!enabled) return res.sendStatus(404);
    const supplied = req.get('Authorization') || '';
    if (!/^Bearer [a-f0-9]{64}$/.test(supplied)) return res.sendStatus(401);
    const bytes = Buffer.from(supplied.slice(7));
    if (!crypto.timingSafeEqual(keyBytes, bytes)) return res.sendStatus(401);
    return next();
  }

  function validToken(req, res, next) {
    if (!TOKEN.test(req.params.token)) return res.sendStatus(404);
    return next();
  }

  function validImage(req, res, next) {
    if (!IMAGE.test(req.params.filename)) return res.sendStatus(404);
    return next();
  }

  // One bounded write/deletion at a time, including parse/decode. A disconnect
  // during async disk work must not unlock another request prematurely.
  function reserve(req, res, next) {
    const current = now();
    if (current - windowStarted >= 60_000) { windowStarted = current; writeCalls = 0; }
    if (mutating || writeCalls >= 60) return res.sendStatus(429);
    writeCalls += 1;
    mutating = true;
    let released = false;
    req.releaseStaging = () => {
      if (!released) { released = true; mutating = false; }
    };
    const releaseIfNotHandling = () => { if (!req.handlingStaging) req.releaseStaging(); };
    res.once('finish', releaseIfNotHandling);
    res.once('close', releaseIfNotHandling);
    next();
  }

  function mutation(handler) {
    return async (req, res) => {
      req.handlingStaging = true;
      try { await handler(req, res); }
      finally { req.releaseStaging(); }
    };
  }

  const parseJpeg = express.raw({ type: 'image/jpeg', limit: MAX_BYTES, inflate: false });
  function jpegBody(req, res, next) {
    if (!req.is('image/jpeg')) return res.sendStatus(415);
    parseJpeg(req, res, error => {
      if (!error) return next();
      return res.sendStatus(error.status === 413 ? 413 : error.status === 415 ? 415 : 400);
    });
  }

  router.put(API_PATH, privateHeaders, authenticate, validToken, validImage, reserve, jpegBody, mutation(async (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length < 4 || body.length > MAX_BYTES ||
        body[0] !== 0xff || body[1] !== 0xd8 || body[body.length - 2] !== 0xff || body[body.length - 1] !== 0xd9) {
      return res.sendStatus(400);
    }
    try {
      const decoder = sharp(body, { failOn: 'warning', limitInputPixels: 1080 * 1080 });
      const meta = await decoder.metadata();
      if (meta.format !== 'jpeg' || meta.width !== 1080 || meta.height !== 1080 || meta.pages > 1) return res.sendStatus(400);
      await decoder.stats(); // Decode the bounded image, not merely its header.
    } catch {
      return res.sendStatus(400);
    }
    const count = await prune();
    const folder = path.join(base, req.params.token);
    const existing = await packageStat(req.params.token);
    if (!existing) {
      if (count >= MAX_PACKAGES) return res.sendStatus(429);
      await fs.mkdir(folder, { mode: 0o700 });
    }
    const target = path.join(folder, req.params.filename);
    const temporary = path.join(folder, '.upload-' + crypto.randomBytes(16).toString('hex'));
    try {
      await fs.writeFile(temporary, body, { flag: 'wx', mode: 0o600 });
      // Link is atomic and fails if a filename is already present (no overwrite).
      await fs.link(temporary, target);
      return res.status(201).json({ ok: true, sha256: crypto.createHash('sha256').update(body).digest('hex') });
    } catch (error) {
      if (error.code === 'EEXIST') return res.sendStatus(409);
      throw error;
    } finally {
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }));

  router.delete('/api/ig-cloud-staging/:token', privateHeaders, authenticate, validToken, reserve, mutation(async (req, res) => {
    await ensureRoot();
    if (await packageStat(req.params.token)) await fs.rm(path.join(base, req.params.token), { recursive: true, force: true });
    return res.sendStatus(204);
  }));

  router.get(PUBLIC_PATH, privateHeaders, validToken, validImage, async (req, res) => {
    if (!enabled) return res.sendStatus(404);
    await ensureRoot();
    const folder = await packageStat(req.params.token);
    if (!folder) return res.sendStatus(404);
    const target = path.join(base, req.params.token, req.params.filename);
    let stat;
    try { stat = await fs.lstat(target); } catch (error) {
      if (error.code === 'ENOENT') return res.sendStatus(404);
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return res.sendStatus(404);
    if (now() - stat.mtimeMs >= TTL_MS) return res.sendStatus(410);
    res.type('image/jpeg');
    return res.sendFile(target, { cacheControl: false, lastModified: false, etag: false }, error => {
      if (error && !res.headersSent) res.sendStatus(error.code === 'ENOENT' ? 404 : 500);
    });
  });

  // Don't leak random package identifiers or filesystem paths to clients.
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    privateHeaders(req, res, () => {});
    return res.sendStatus(500);
  });

  if (enabled && cleanupIntervalMs > 0) {
    const timer = setInterval(async () => {
      if (mutating) return;
      mutating = true;
      try { await prune(); } catch { /* Retry next tick; stale reads fail closed. */ }
      finally { mutating = false; }
    }, cleanupIntervalMs);
    timer.unref();
  }
  return router;
}

module.exports = { createRouter };
