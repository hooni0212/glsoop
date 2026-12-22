const { test, expect } = require('@playwright/test');
const { run } = require('../../utils/dbAsync');
const { logUxEvent } = require('../../utils/uxEvents');
const { analyticsPath, sanitizeAnalyticsProperties, normalizeAcquisitionContext } = require('../../utils/acquisitionContext');
const { fetchAcquisitionFunnel } = require('../../services/acquisitionFunnel');
const { E2E_SESSION_PASSWORD_HASH, loginWithSession } = require('./session-auth');

test('분석 URL과 속성에서 이메일·인증 정보·query를 제거한다', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  expect(analyticsPath('/html/verify-email.html?email=private@example.test&token=secret#otp')).toBe('/html/verify-email.html');
  expect(analyticsPath('https://example.test/path?token=secret', true)).toBe('https://example.test/path');
  expect(sanitizeAnalyticsProperties({ email: 'x', pw: 'x', otp_code: 'x', token: 'x',
    detail: 'private@example.test', nested: { safe: 'value', password: 'x' },
    landing_path: '/start?email=private@example.test', prompt_key: 'everyday-v1-scene' }))
    .toEqual({ detail: null, nested: { safe: 'value' }, landing_path: '/start', prompt_key: 'everyday-v1-scene' });
  expect(normalizeAcquisitionContext({ anonymous_id: 'anon-1', session_id: 'session-1',
    properties: { utm_campaign: 'campaign_01', utm_source: 'private@example.test', email: 'x' } }))
    .toEqual({ anonymous_id: 'anon-1', session_id: 'session-1', properties: { utm_campaign: 'campaign_01' } });
});

test('퍼널은 동일 세션과 서버 확정 신규 사용자·실제 첫 글만 세고 24시간 관찰을 구분한다', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const campaign = 'acquisition_fixture_20261219';
  const now = new Date();
  const at = offset => new Date(now.getTime() + offset).toISOString();
  const landedAt = at(-3 * 86400000);
  const properties = JSON.stringify({ utm_campaign: campaign, prompt_key: 'fixture-prompt' });
  for (const [id, admin] of [[41619, 0], [41620, 0], [41621, 1]]) {
    await run('INSERT INTO users(id,name,nickname,email,pw,is_verified,is_admin) VALUES(?,?,?,?,?,1,?)',
      [id, '유입검증', `funnel-${id}`, `funnel-${id}@glsoop.test`, E2E_SESSION_PASSWORD_HASH, admin]);
  }
  for (let index = 1; index <= 3; index++) {
    await run(`INSERT INTO ux_events(event_name,source,anonymous_id,session_id,properties_json,created_at)
      VALUES('landing_view','web_client',?,?,?,?)`, [`fixture-anon-${index}`, `fixture-session-${index}`, properties, landedAt]);
  }
  await run(`INSERT INTO ux_events(user_id,event_name,source,anonymous_id,session_id,properties_json,created_at)
    VALUES(41621,'landing_view','web_client','fixture-admin','fixture-admin',?,?)`, [properties, landedAt]);
  for (const event of ['today_prompt_view', 'today_prompt_start', 'verify_email_success', 'post_create_success']) {
    for (let duplicate = 0; duplicate < 3; duplicate++) {
      await run(`INSERT INTO ux_events(event_name,source,anonymous_id,session_id,properties_json,created_at)
        VALUES(?,'web_client','fixture-anon-1','fixture-session-1',?,?)`, [event, properties, at(-3 * 86400000 + 60000)]);
    }
  }
  await run(`INSERT INTO user_acquisition_contexts(user_id,anonymous_id,session_id,properties_json,verified_at)
    VALUES(41619,'fixture-anon-1','fixture-session-1',?,?),
    (41620,'fixture-anon-2','fixture-session-2',?,?)`, [properties, at(-3 * 86400000 + 600000), properties, at(-3600000)]);
  await run(`INSERT INTO posts(user_id,title,content,category,created_at) VALUES
    (41619,'실제 첫 글','본문','short',?),
    (41620,'미래 글은 현재 성과 아님','본문','short',?)`, [at(-3 * 86400000 + 1200000), at(3 * 3600000)]);
  expect(await fetchAcquisitionFunnel({ campaign, now })).toMatchObject({
    landing_sessions: 3, prompt_view_sessions: 1, prompt_start_sessions: 1,
    verified_sessions: 2, first_post_sessions: 1, verified_users: 2,
    matured_24h_users: 1, first_post_24h_users: 1, pending_24h_users: 1, first_post_24h_rate: 100,
  });
  expect(await fetchAcquisitionFunnel({ campaign: 'unrelated_campaign', now })).toMatchObject({ landing_sessions: 0, first_post_24h_rate: null });
  expect((await request.get('/api/admin/overview')).status()).toBe(401);
  await loginWithSession(page, 'funnel-41621@glsoop.test', { ip: '198.51.100.221' });
  const response = await page.request.get(`/api/admin/overview?campaign=${campaign}`);
  expect(response.status()).toBe(200);
  expect((await response.json()).acquisition_funnel.landing_sessions).toBe(3);
  await page.goto('/admin');
  await expect(page.locator('#adminAcquisitionTitle')).toBeVisible();
  await expect(page.locator('#adminAcquisitionTitle')).toHaveText('웹 첫 방문에서 첫 글까지');
  await page.locator('#adminAcquisitionCampaign').fill(campaign);
  await page.locator('#adminAcquisitionApply').click();
  await expect(page.locator('#adminAcquisitionCampaign')).toHaveValue(campaign);
  await expect(page.locator('#adminAcquisitionTitle').locator('..')).toContainText('100.0%');
  await page.locator('#adminAcquisitionTitle').locator('..').screenshot({ path: testInfo.outputPath('acquisition-funnel.png') });
  await page.locator('#adminAcquisitionCampaign').fill('invalid@example.test');
  await page.locator('#adminAcquisitionApply').click();
  expect(await page.locator('#adminAcquisitionCampaign').evaluate(input => input.validity.valid)).toBe(false);
});
