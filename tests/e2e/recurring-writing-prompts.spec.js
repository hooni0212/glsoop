const { test, expect } = require('@playwright/test');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const {
  DAILY_WRITING_CAMPAIGN_KEY: EVENT_KEY,
  getDefaultWritingEventStatus: statusAt,
  getWritingEventPrompt,
  buildWritingEventContext,
} = require('../../utils/dailyWritingCampaign');
const { RECURRING_WRITING_PROMPTS: prompts } = require('../../utils/recurringWritingPrompts');
const { queueDailyWritingProjectPush } = require('../../services/writingProjectPushReminder');
const { loginWithApiSession, E2E_SESSION_PASSWORD_HASH } = require('./session-auth');

const endpoint = `/api/writing-events/${EVENT_KEY}`;
const USER_ID = 40619;
const EMAIL = 'recurring-writing@glsoop.test';

async function withDb(callback) {
  const db = new sqlite3.Database(path.resolve(process.env.DB_PATH));
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (error) { error ? reject(error) : resolve(this); });
  });
  try { return await callback(run); }
  finally { await new Promise(resolve => db.close(resolve)); }
}

test('KST 자정에 시작하고 30번째 글감 다음 날 첫 글감으로 이어진다', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  expect(statusAt(new Date('2026-12-18T14:59:59.999Z')).active).toBe(false);
  const first = statusAt(new Date('2026-12-18T15:00:00.000Z'));
  expect(first).toMatchObject({ active: true, scheduleMode: 'recurring', currentDay: 1,
    cycleNumber: 1, cycleStartsLocalDate: '2026-12-19', cycleEndsLocalDate: '2027-01-17' });
  expect(statusAt(new Date('2027-01-17T14:59:59.999Z')).currentDay).toBe(30);
  const second = statusAt(new Date('2027-01-17T15:00:00.000Z'));
  expect(second).toMatchObject({ active: true, currentDay: 1, cycleNumber: 2,
    cycleStartsLocalDate: '2027-01-18', cycleEndsLocalDate: '2027-02-16' });
  expect(second.prompt.key).toBe(first.prompt.key);
  // Exercise every date across leap days and year boundaries, not just one wrap.
  for (let day = 0; day < 1500; day++) {
    const status = statusAt(new Date(Date.parse('2026-12-18T15:00:00Z') + day * 86400000));
    expect(status.active).toBe(true);
    expect(status.currentDay).toBe(day % 30 + 1);
    expect(status.cycleNumber).toBe(Math.floor(day / 30) + 1);
  }
});

test('과거 일정과 글감 key는 보존하고 새 글감도 정식 발행 context로 검증한다', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  expect(statusAt(new Date('2026-06-20T03:00:00Z')).prompt.key).toBe('day-07-rain-memory');
  expect(statusAt(new Date('2026-07-14T03:00:00Z')).prompt.key).toBe('day-01-kind-gaze');
  expect(statusAt(new Date('2026-08-13T03:00:00Z')).prompt.key).toBe('cycle3-day-01-late-summer');
  expect(statusAt(new Date('2026-09-12T03:00:00Z')).active).toBe(false);
  expect(getWritingEventPrompt(EVENT_KEY, 'day-07-rain-memory')).toBeTruthy();
  expect(new Set(prompts.map(prompt => prompt.key)).size).toBe(30);
  expect(prompts.map(prompt => prompt.day)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  expect(buildWritingEventContext(EVENT_KEY, prompts[0].key)).toMatchObject({
    eventKey: EVENT_KEY, eventTitle: '오늘의 글감', promptDay: 1, promptTitle: prompts[0].title,
  });
  expect(buildWritingEventContext(EVENT_KEY, 'unknown-prompt')).toBeNull();
});

test('상시 글감으로 바뀌어도 기존 자동 푸시를 재개하지 않는다', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  const summary = await queueDailyWritingProjectPush({ nowMs: Date.parse('2026-12-19T00:10:00Z'), force: true });
  expect(summary).toMatchObject({ skipped: true, reason: 'recurring_reminder_disabled', queued_count: 0 });
});

test('공개 API와 홈이 종료 기한 없이 같은 글감을 제공한다', async ({ page, request }, testInfo) => {
  const response = await request.get(endpoint);
  expect(response.status()).toBe(200);
  const data = await response.json();
  expect(data.event).toMatchObject({ active: true, schedule_mode: 'recurring', total_days: 30,
    current_day: 1, cycle_number: 1, cycle_starts_local_date: '2026-12-19', cycle_ends_local_date: '2027-01-17' });
  expect(data.today_prompt.key).toBe(prompts[0].key);
  expect(data.progress_steps).toHaveLength(30);
  await page.goto('/');
  const card = page.locator('#homeWritingCampaign');
  await expect(card).toBeVisible();
  await expect(card).toContainText(prompts[0].title);
  await expect(card).toContainText('매일 한 가지 글감으로 다시 만나요');
  await expect(card.locator('.home-writing-campaign__progress')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await card.screenshot({ path: testInfo.outputPath('recurring-home.png') });
});

test('이번 순환의 기록은 KST 경계를 지키고 중복 글·과거 글이 새 기록을 밀어내지 않는다', async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome');
  await withDb(async run => {
    await run('INSERT INTO users (id,name,nickname,email,pw,is_verified,account_status) VALUES (?,?,?,?,?,1,?)',
      [USER_ID, '순환테스트', 'recurring_writer', EMAIL, E2E_SESSION_PASSWORD_HASH, 'active']);
    const insert = async (title, createdAt, prompt) => {
      const row = await run('INSERT INTO posts (user_id,title,content,category,created_at) VALUES (?,?,?,?,?)',
        [USER_ID, title, '순환형 글감의 기록입니다.', 'short', createdAt]);
      await run(`INSERT INTO post_writing_event_contexts
        (post_id,user_id,event_key,event_title,prompt_key,prompt_day,prompt_title,prompt_body,source)
        VALUES (?,?,?,?,?,?,?,?,?)`, [row.lastID, USER_ID, EVENT_KEY, '오늘의 글감', prompt.key,
        prompt.day, prompt.title, prompt.body, 'daily_writing_project']);
    };
    await insert('시작 직전 과거 글', '2026-12-18 14:59:59', prompts[2]);
    await insert('시작 경계 글', '2026-12-18 15:00:00', prompts[0]);
    for (let i = 0; i < 35; i++) await insert(`중복 글 ${i}`, '2026-12-19 01:00:00', prompts[0]);
    await insert('마지막 경계 직전 글', '2027-01-17 14:59:59', prompts[1]);
    await insert('다음 순환 글', '2027-01-17 15:00:00', prompts[3]);
  });
  expect((await request.get(`${endpoint}/me/posts?scope=current_cycle`)).status()).toBe(401);
  await loginWithApiSession(request, EMAIL, { ip: '198.51.100.219' });
  const current = await (await request.get(`${endpoint}/me/posts?limit=30&scope=current_cycle`)).json();
  expect(current.posts.map(post => post.title)).toEqual(['중복 글 34', '마지막 경계 직전 글']);
  const history = await (await request.get(`${endpoint}/me/posts?limit=30`)).json();
  expect(history.posts).toHaveLength(30);
  expect(history.posts[0].title).toBe('시작 경계 글');
  await loginWithApiSession(page.request, EMAIL, { ip: '198.51.100.220' });
  await page.goto('/html/growth.html');
  await expect(page.locator('#growthWritingCampaign')).toContainText('작성 2개');
  await expect(page.locator('#growthWritingCampaign')).not.toContainText('시작 직전 과거 글');
  await expect(page.locator('#growthWritingCampaign')).toContainText('이번 순환에 남긴 글');
});
