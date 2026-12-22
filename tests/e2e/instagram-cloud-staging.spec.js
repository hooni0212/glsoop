const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const sharp = require('sharp');

// Synthetic key supplied only to the isolated test webServer via playwright.config.js.
const auth = { Authorization: 'Bearer ' + 'd'.repeat(64), 'Content-Type': 'image/jpeg' };

test('HTTPS card staging works on the real dev app without changing old routes', async ({ request }) => {
  const token = crypto.randomBytes(24).toString('base64url');
  const upload = '/api/ig-cloud-staging/' + token + '/images/01.jpg';
  const pub = '/ig-cloud-staging/' + token + '/images/01.jpg';
  const deletePath = '/api/ig-cloud-staging/' + token;
  const image = await sharp({create:{width:1080,height:1080,channels:3,background:'#f6f3eb'}}).jpeg().toBuffer();
  try {
    expect((await request.put(upload, {headers:{'Content-Type':'image/jpeg'},data:image})).status()).toBe(401);
    const receipt = await request.put(upload,{headers:auth,data:image});
    expect(receipt.status()).toBe(201);
    expect((await receipt.json()).sha256).toBe(crypto.createHash('sha256').update(image).digest('hex'));
    const served = await request.get(pub);
    expect(served.status()).toBe(200);
    expect(served.headers()['content-type']).toContain('image/jpeg');
    expect(served.headers()['cache-control']).toContain('no-store');
    expect(await served.body()).toEqual(image);
    expect((await request.delete(deletePath,{headers:auth})).status()).toBe(204);
    expect((await request.get(pub)).status()).toBe(404);
  } finally {
    await request.delete(deletePath,{headers:auth});
  }
});
