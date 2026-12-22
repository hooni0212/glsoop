'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const sharp = require('sharp');
const { createRouter } = require('../../routes/instagramCloudStagingRoutes');

const key = 'a'.repeat(64); // synthetic test-only credential
const token = 'X'.repeat(32);
const other = 'Y'.repeat(32);
const route = '/api/ig-cloud-staging/';
const publicRoute = '/ig-cloud-staging/';
const auth = { Authorization: 'Bearer ' + key, 'Content-Type': 'image/jpeg' };

async function fixture(t, { enabled = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ig-cloud-test-'));
  let clock = Date.now();
  const app = express();
  app.use(createRouter({ root, key: enabled ? key : '', now: () => clock, cleanupIntervalMs: 0 }));
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', error => error ? reject(error) : resolve(s));
  });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(root, {recursive:true, force:true}); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (url, opts) => fetch(base + url, opts);
  const image = await sharp({create:{width:1080,height:1080,channels:3,background:'#123456'}}).jpeg().toBuffer();
  const put = (tok = token, file = '01.jpg', body = image, headers = auth) => request(route+tok+'/images/'+file,{method:'PUT',headers,body});
  return { root, request, image, put, advance(ms) { clock += ms; } };
}

test('closed by default, auth required, valid JPEG roundtrip, idempotent delete', async t => {
  const off = await fixture(t, {enabled:false});
  assert.equal((await off.put()).status,404);
  assert.equal((await off.request(publicRoute+token+'/images/01.jpg')).status,404);
  const f = await fixture(t);
  assert.equal((await f.put(token,'01.jpg',f.image,{'Content-Type':'image/jpeg'})).status,401);
  assert.equal((await f.put(token,'01.jpg',f.image,{...auth,Authorization:'Bearer '+'b'.repeat(64)})).status,401);
  assert.deepEqual(await fs.readdir(f.root),[]);
  const p = await f.put(); assert.equal(p.status,201);
  assert.equal((await p.json()).sha256, crypto.createHash('sha256').update(f.image).digest('hex'));
  const result = await f.request(publicRoute+token+'/images/01.jpg');
  assert.equal(result.status,200); assert.equal(result.headers.get('content-type'),'image/jpeg');
  assert.match(result.headers.get('cache-control'),/no-store/);
  assert.equal(result.headers.get('cdn-cache-control'),'no-store');
  assert.match(result.headers.get('x-robots-tag'),/noindex/);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), f.image);
  assert.equal((await f.put()).status,409); // prevent overwrite
  assert.equal((await f.request(route+token,{method:'DELETE'})).status,401);
  assert.equal((await f.put(other)).status,201);
  assert.equal((await f.request(route+token,{method:'DELETE',headers:auth})).status,204);
  assert.equal((await f.request(route+token,{method:'DELETE',headers:auth})).status,204);
  assert.equal((await f.request(publicRoute+token+'/images/01.jpg')).status,404);
  assert.equal((await f.request(publicRoute+other+'/images/01.jpg')).status,200);
});

test('rejects traversal, invalid content, wrong dimensions and oversize', async t => {
  const f = await fixture(t);
  assert.equal((await f.put('short')).status,404);
  assert.equal((await f.put(token,'11.jpg')).status,404);
  assert.equal((await f.put(token,'%2e%2e%2f01.jpg')).status,404);
  assert.equal((await f.put(token,'01.png')).status,404);
  assert.equal((await f.put(token,'01.jpg',f.image,{...auth,'Content-Type':'image/png'})).status,415);
  assert.equal((await f.put(token,'01.jpg',Buffer.from([0xff,0xd8,0xff,0xd9]))).status,400);
  const tiny = await sharp({create:{width:1,height:1,channels:3,background:'red'}}).jpeg().toBuffer();
  assert.equal((await f.put(token,'01.jpg',tiny)).status,400);
  assert.equal((await f.put(token,'01.jpg',Buffer.alloc(2*1024*1024+1))).status,413);
  assert.deepEqual(await fs.readdir(f.root),[]);
  assert.equal((await f.put()).status,201);
});

test('expiry, pruning quota and symlink protection', async t => {
  const f = await fixture(t);
  assert.equal((await f.put()).status,201);
  f.advance(60*60*1000+2000);
  assert.equal((await f.request(publicRoute+token+'/images/01.jpg')).status,410);
  assert.equal((await f.put(other)).status,201);
  assert.equal((await f.request(publicRoute+token+'/images/01.jpg')).status,404);
  const external = await fs.mkdtemp(path.join(os.tmpdir(),'ig-cloud-external-'));
  t.after(() => fs.rm(external,{recursive:true,force:true}));
  const link = 'Z'.repeat(32);
  await fs.writeFile(path.join(external,'01.jpg'),f.image);
  await fs.symlink(external,path.join(f.root,link));
  assert.equal((await f.request(publicRoute+link+'/images/01.jpg')).status,404);
  assert.equal((await f.request(route+link,{method:'DELETE',headers:auth})).status,204);
  assert.equal(await fs.lstat(path.join(external,'01.jpg')).then(s=>s.isFile()),true);
  // Quota counts only app-owned valid package dirs (one current + seven).
  for (let i=0;i<7;i++) await fs.mkdir(path.join(f.root,String(i).repeat(32)),{mode:0o700});
  f.advance(-60*60*1000-2000);
  assert.equal((await f.put('Q'.repeat(32))).status,429);
});
