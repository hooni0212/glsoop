const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

// Run with playwright.first-writing.config.js (isolated DB and local outbox).
const outboxPath = process.env.MAIL_OUTBOX_PATH;
const dbPath = path.resolve(process.env.DB_PATH || 'tmp/e2e_playwright.sqlite');
const campaignQuery = 'utm_source=instagram&utm_medium=organic_social&utm_campaign=today_prompt_20261216&utm_content=one_sentence';

async function readRows(sql, params = []) {
  const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
  try {
    return await new Promise((resolve, reject) => db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)));
  } finally {
    await new Promise(resolve => db.close(resolve));
  }
}

async function signupAndVerify(page, testInfo) {
  await page.waitForLoadState('domcontentloaded');
  const suffix = `${testInfo.project.name.replace(/-/g, '')}${Date.now()}`;
  const email = `${suffix}@glsoop.test`;
  const password = 'WritingTest123!';
  await page.locator('#signupForm input[name="name"]').fill('첫문장테스트');
  await page.locator('#signupForm input[name="nickname"]').fill(suffix);
  await page.locator('#signupForm input[name="email"]').fill(email);
  await page.locator('#signupForm input[name="pw"]').fill(password);
  for (const field of ['age_confirmed', 'terms_agreed', 'privacy_agreed']) {
    await page.locator(`#signupForm input[name="${field}"]`).check();
  }
  await page.locator('#signupForm button[type="submit"]').click();
  await expect(page).toHaveURL(/\/html\/verify-email.html\?/);
  await page.waitForLoadState('domcontentloaded');
  const entries = fs.readFileSync(outboxPath, 'utf8').trim().split('\n').map(JSON.parse);
  const otp = entries.findLast(entry => entry.to === email && entry.type === 'signup_otp').otpCode;
  // Exercise the real OTP mismatch response, then recover with the real outbox code.
  await page.locator('input[name="verification_code"]').fill(otp === '000000' ? '111111' : '000000');
  await page.locator('#verifyEmailForm button[type="submit"]').click();
  await expect(page.locator('#verifyError')).toContainText('올바르지 않습니다');
  await page.locator('input[name="verification_code"]').fill(otp);
  await page.locator('#verifyEmailForm button[type="submit"]').click();
  await expect(page).toHaveURL(/\/html\/login.html\?/);
  await page.waitForLoadState('domcontentloaded');
  await page.locator('#loginForm input[name="email"]').fill(email);
  await page.locator('#loginForm input[name="pw"]').fill(password);
  await page.locator('#loginForm button[type="submit"]').click();
  return email;
}

test.describe('First writing through real email signup', () => {
  test.skip(!outboxPath, 'Requires isolated outbox mail transport');

  test('only forwards safe writing destinations to signup', async ({ page }) => {
    for (const next of ['//example.test', '/\\example.test', 'https://example.test', '/\n/example.test', '/html/login.html', '/write/../html/signup.html']) {
      await page.goto(`/html/login.html?${new URLSearchParams({ next })}`);
      await expect(page.getByRole('link', { name: '회원가입', exact: true })).toHaveAttribute('href', '/html/signup.html');
    }
  });

  test('preserves the selected prompt through signup and first publication', async ({ page, request }, testInfo) => {
    const status = await (await request.get('/api/writing-events/glsoop-monthly-writing-project-prototype')).json();
    expect(status.event.active).toBe(true);
    await page.goto(`/start?${campaignQuery}`);
    await page.getByRole('link', { name: '글숲 홈으로 이동' }).click();
    await page.locator('#homeWritingCampaign').getByRole('link', { name: '이 주제로 쓰기' }).click();
    await page.locator('#glsoopAuthGateLoginBtn').click();
    await expect(page).toHaveURL(/\/html\/login.html\?/);
    const next = new URL(page.url()).searchParams.get('next');
    expect(next.startsWith(status.today_prompt.write_path)).toBe(true);
    const signupLink = page.getByRole('link', { name: '회원가입', exact: true });
    await expect(signupLink).toHaveAttribute('href', /[?&]next=/);
    await signupLink.click();
    await expect(page).toHaveURL(/\/html\/signup.html\?/);
    expect(new URL(page.url()).searchParams.get('next')).toBe(next);
    const email = await signupAndVerify(page, testInfo);
    await expect(page).toHaveURL(new RegExp('/write\\?'));
    await expect(page.locator('#editorWritingCampaign')).toContainText(status.today_prompt.title);
    await expect(page.locator('#categorySelect')).toHaveValue(status.today_prompt.defaultCategory);
    await publishAndCheck(page, email, status.today_prompt.key);
  });

  test('plain web signup still reaches the editor and publishes a first sentence', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile-webkit', 'iPhone primary CTA opens the App Store');
    await page.goto(`/start?${campaignQuery}`);
    await page.locator('#startPrimaryCta').click();
    const email = await signupAndVerify(page, testInfo);
    await expect(page).toHaveURL(/\/html\/editor.html(?:\?|$)/);
    await publishAndCheck(page, email);
  });

  test('direct campaign home visits keep attribution through a first prompt post', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Direct landing variant runs once');
    await page.goto(`/?${campaignQuery}`);
    await page.locator('#homeWritingCampaign').getByRole('link', { name: '이 주제로 쓰기' }).click();
    await page.locator('#glsoopAuthGateLoginBtn').click();
    await page.getByRole('link', { name: '회원가입', exact: true }).click();
    const email = await signupAndVerify(page, testInfo);
    await expect(page).toHaveURL(/\/write\?/);
    const promptKey = new URL(page.url()).searchParams.get('campaignPromptKey');
    await publishAndCheck(page, email, promptKey);
  });
});

async function publishAndCheck(page, email, promptKey) {
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#postTitle').fill('오늘의 첫 문장');
  await page.locator('.ql-editor').fill('오늘 오래 남겨 두고 싶은 장면을 한 문장으로 적습니다.');
  await page.locator('#categorySelect').selectOption('essay');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/posts') && response.request().method() === 'POST');
  await page.locator('#saveBtn').click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  await expect(page).toHaveURL(/\/html\/mypage.html$/);
  const rows = await readRows(`SELECT p.id, p.content, u.is_verified, ctx.prompt_key
    FROM posts p JOIN users u ON u.id=p.user_id
    LEFT JOIN post_writing_event_contexts ctx ON ctx.post_id=p.id WHERE u.email=?`, [email]);
  expect(rows).toHaveLength(1);
  expect(rows[0].is_verified).toBe(1);
  expect(rows[0].content).toContain('오늘 오래 남겨 두고 싶은 장면');
  expect(rows[0].prompt_key).toBe(promptKey || null);
  const acquisition = await readRows(`SELECT a.anonymous_id, a.session_id, a.properties_json
    FROM user_acquisition_contexts a JOIN users u ON u.id=a.user_id WHERE u.email=?`, [email]);
  expect(acquisition).toHaveLength(1);
  expect(JSON.parse(acquisition[0].properties_json).utm_campaign).toBe('today_prompt_20261216');
  const confirmed = await readRows(`SELECT anonymous_id,session_id FROM ux_events
    WHERE user_id=(SELECT id FROM users WHERE email=?) AND event_name='verify_email_success' AND source='server_auth'`, [email]);
  expect(confirmed[0]).toMatchObject({ anonymous_id: acquisition[0].anonymous_id, session_id: acquisition[0].session_id });
  await expect(page.locator('body')).toContainText('오늘의 첫 문장');
  // Long `next` URLs must not erase the signup funnel while restoring a prompt.
  // Compare only browser events; server success events use separate identities.
  await expect.poll(async () => {
    const events = await readRows(`SELECT event_name, anonymous_id, session_id, page_path, properties_json
      FROM ux_events WHERE source='web_client' AND anonymous_id IN (
        SELECT anonymous_id FROM ux_events WHERE user_id=(SELECT id FROM users WHERE email=?)
        AND source='web_client' AND event_name='post_create_success'
      ) AND event_name IN ('landing_view','signup_view','verify_email_success','post_create_success')`, [email]);
    return {
      names: [...new Set(events.map(event => event.event_name))].sort(),
      visitors: new Set(events.map(event => event.anonymous_id)).size,
      sessions: new Set(events.map(event => event.session_id)).size,
      attributed: events.every(event => JSON.parse(event.properties_json).utm_campaign === 'today_prompt_20261216'),
      boundedPaths: events.every(event => event.page_path.length <= 255),
    };
  }).toEqual({
    names: ['landing_view','post_create_success','signup_view','verify_email_success'],
    visitors: 1, sessions: 1, attributed: true, boundedPaths: true,
  });
}
