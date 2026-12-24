const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const http = require('node:http');
const net = require('node:net');
const sqlite3 = require('sqlite3');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { E2E_SESSION_PASSWORD_HASH, loginWithApiSession } = require('./session-auth');

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const DB_PATH = path.resolve(ROOT, process.env.DB_PATH);
const USER = 99201;
const ADMIN = 99202;
let db;
let accountId;
let token;
let credentialId;
const accounts = [];
const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(error) {
  if (error) reject(error); else resolve(this);
}));
const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)));

async function account(scopes = ['overview:read', 'users:read', 'alerts:read']) {
  const created = await run('INSERT INTO ops_accounts (name, scopes_json) VALUES (?, ?)',
    [`ops-test-${crypto.randomUUID()}`, JSON.stringify(scopes)]);
  accounts.push(created.lastID);
  return created.lastID;
}
async function credential(owner = accountId, label = 'test') {
  const value = `gops_${crypto.randomBytes(32).toString('base64url')}`;
  const id = crypto.randomUUID();
  await run('INSERT INTO ops_credentials (id, account_id, label, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)',
    [id, owner, label, crypto.createHash('sha256').update(value).digest('hex'), new Date(Date.now() + 3600000).toISOString()]);
  return { id, token: value };
}
const auth = (value = token) => ({ Authorization: `Bearer ${value}` });

test.describe('Codex read-only operations', () => {
  test.beforeAll(async () => {
    db = new sqlite3.Database(DB_PATH);
    db.configure('busyTimeout', 5000);
    accountId = await account();
    for (const [id, nickname, isAdmin] of [[USER, 'ops_fixture_reader', 0], [ADMIN, 'ops_fixture_admin', 1]]) {
      await run(`INSERT INTO users (id, name, nickname, email, pw, is_admin, is_verified)
        VALUES (?, 'PRIVATE_NAME', ?, ?, ?, ?, 1)`, [id, nickname, `ops-${id}@glsoop.test`, E2E_SESSION_PASSWORD_HASH, isAdmin]);
    }
    await run(`INSERT INTO posts (id, user_id, title, content) VALUES (992011, ?, 'PRIVATE_TITLE', 'PRIVATE_BODY')`, [USER]);
    await run(`INSERT INTO ux_events (user_id, event_name, source, session_id, page_path)
      VALUES (?, 'native_app_open', 'native', 'PRIVATE_SESSION', '/PRIVATE_PATH')`, [USER]);
    await run(`INSERT INTO admin_operational_alerts (code, title, message, context_json, level, status)
      VALUES ('OPS_FIXTURE', 'PRIVATE_TITLE', 'PRIVATE_MESSAGE', '{"email":"PRIVATE_CONTEXT"}', 'warn', 'open')`);
  });
  test.beforeEach(async () => {
    ({ id: credentialId, token } = await credential());
  });
  test.afterAll(async () => {
    if (!db) return;
    for (const id of accounts) {
      await run('DELETE FROM ops_audit_events WHERE account_id = ?', [id]);
      await run('DELETE FROM ops_credentials WHERE account_id = ?', [id]);
      await run('DELETE FROM ops_accounts WHERE id = ?', [id]);
    }
    await run('DELETE FROM ux_events WHERE user_id = ?', [USER]);
    await run('DELETE FROM posts WHERE id = 992011');
    await run('DELETE FROM admin_operational_alerts WHERE code = ?', ['OPS_FIXTURE']);
    await run('DELETE FROM auth_sessions WHERE user_id IN (?, ?)', [USER, ADMIN]);
    await run('DELETE FROM auth_login_state WHERE user_id IN (?, ?)', [USER, ADMIN]);
    await run('DELETE FROM users WHERE id IN (?, ?)', [USER, ADMIN]);
    await new Promise((resolve) => db.close(resolve));
  });

  test('requires a service bearer and cannot use it for legacy admin or user writes', async ({ request }) => {
    expect((await request.get('/api/ops/v1/users')).status()).toBe(401);
    await loginWithApiSession(request, `ops-${ADMIN}@glsoop.test`);
    expect((await request.get('/api/admin/users')).status()).toBe(200);
    expect((await request.get('/api/ops/v1/users')).status()).toBe(401);
    expect((await request.get('/api/admin/users', { headers: auth() })).status()).toBe(401);
    expect((await request.delete(`/api/admin/users/${USER}`, { headers: auth() })).status()).toBe(401);
    expect((await request.put('/api/me', { headers: auth(), data: { nickname: 'changed' } })).status()).toBe(401);
    expect((await request.delete(`/api/ops/v1/users/${USER}`, { headers: auth() })).status()).toBe(405);
    expect((await request.post('/api/ops/v1/entitlements/grant', { headers: auth(), data: {} })).status()).toBe(405);
    expect((await all('SELECT nickname FROM users WHERE id = ?', [USER]))[0].nickname).toBe('ops_fixture_reader');
  });

  test('returns a strict user projection with bounded literal nickname search', async ({ request }) => {
    const response = await request.get('/api/ops/v1/users?search=ops_fixture_reader&limit=1', { headers: auth() });
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    const data = await response.json();
    expect(data.users).toHaveLength(1);
    expect(data.users[0]).toMatchObject({ id: USER, nickname: 'ops_fixture_reader', is_verified: true, account_status: 'active' });
    expect(Object.keys(data.users[0]).sort()).toEqual(['id', 'nickname', 'is_verified', 'account_status', 'created_at', 'created_at_note'].sort());
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE_|@glsoop|token_hash|"pw"/);
    const admin = await request.get(`/api/ops/v1/users/${ADMIN}`, { headers: auth() });
    expect(admin.status()).toBe(404);
    expect((await request.get('/api/ops/v1/users?search=%25%25', { headers: auth() }).then((r) => r.json())).users).toHaveLength(0);
    for (const query of ['limit=101', 'limit=1.5', 'page=0', 'filter=invalid', 'search=x', 'email=test', 'sort=id']) {
      expect((await request.get(`/api/ops/v1/users?${query}`, { headers: auth() })).status()).toBe(400);
    }
  });

  test('summarizes retained content and recorded activity without exposing raw content', async ({ request }) => {
    const response = await request.get(`/api/ops/v1/users/${USER}/activity-summary?days=7`, { headers: auth() });
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data.posts).toMatchObject({ retained_total: 1, period_count: 1 });
    expect(data.activity.recorded_event_count).toBe(1);
    expect(data.activity.recorded_active_days).toBe(1);
    expect(data.definitions.activity).toContain('미접속을 확정하지');
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE_|@glsoop|"content"|"title"/);
    expect((await request.get('/api/ops/v1/users/not-an-id', { headers: auth() })).status()).toBe(400);
    expect((await request.get(`/api/ops/v1/users/${USER}/activity-summary?days=8`, { headers: auth() })).status()).toBe(400);
  });

  test('reuses the existing overview and omits alert free text', async ({ request }) => {
    const overview = await request.get('/api/ops/v1/overview?days=30', { headers: auth() });
    expect(overview.status()).toBe(200);
    expect(await overview.json()).toMatchObject({ ok: true, timezone: 'Asia/Seoul', period: { days: 30 } });
    const response = await request.get('/api/ops/v1/operational-alerts', { headers: auth() });
    const data = await response.json();
    expect(data.alerts.some((item) => item.code === 'OPS_FIXTURE')).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/PRIVATE_|context_json|"message"|"title"/);
  });

  test('checks scopes, expiry, revocation and account status on every request', async ({ request }) => {
    const scopedAccount = await account(['overview:read']);
    const scoped = await credential(scopedAccount);
    expect((await request.get('/api/ops/v1/users', { headers: auth(scoped.token) })).status()).toBe(403);
    expect((await request.get('/api/ops/v1/overview', { headers: auth(scoped.token) })).status()).toBe(200);
    await run('UPDATE ops_accounts SET scopes_json = ? WHERE id = ?', ['["users:read"]', scopedAccount]);
    expect((await request.get('/api/ops/v1/overview', { headers: auth(scoped.token) })).status()).toBe(403);
    await run("UPDATE ops_credentials SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [scoped.id]);
    expect((await request.get('/api/ops/v1/users', { headers: auth(scoped.token) })).status()).toBe(401);
    const local = await credential(scopedAccount, 'local');
    const cloud = await credential(scopedAccount, 'cloud');
    await run('UPDATE ops_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?', [local.id]);
    expect((await request.get('/api/ops/v1/users', { headers: auth(local.token) })).status()).toBe(401);
    expect((await request.get('/api/ops/v1/users', { headers: auth(cloud.token) })).status()).toBe(200);
    await run('UPDATE ops_accounts SET enabled = 0 WHERE id = ?', [scopedAccount]);
    expect((await request.get('/api/ops/v1/users', { headers: auth(cloud.token) })).status()).toBe(401);
  });

  test('diagnoses backlog and request groups without leaking stored text or changing queue state', async ({ request }) => {
    const read = async () => {
      const response = await request.get('/api/ops/v1/overview?days=7', { headers: auth() });
      expect(response.status()).toBe(200);
      return (await response.json()).diagnostics;
    };
    const before = await read();
    const queueIds = [];
    const reportIds = [];
    const metricRows = [];
    let activityId;
    let activeToken;
    let disabledToken;
    try {
      activityId = (await run(`INSERT INTO activity_events (recipient_user_id, event_type, title, body)
        VALUES (?, 'system', 'PRIVATE_DIAGNOSTIC', 'PRIVATE_DIAGNOSTIC')`, [USER])).lastID;
      for (const enabled of [1, 0]) {
        const id = (await run(`INSERT INTO push_tokens (user_id, token, platform, enabled)
          VALUES (?, ?, 'unknown', ?)`, [USER, `PRIVATE_DEVICE_${crypto.randomUUID()}`, enabled])).lastID;
        if (enabled) activeToken = id; else disabledToken = id;
      }
      const clock = (await all(`SELECT CURRENT_TIMESTAMP AS now, datetime('now', '+1 day') AS later,
        datetime('now', '-61 minutes') AS stale, date('now', '+9 hours') AS day,
        date('now', '-60 days', '+9 hours') AS outside`))[0];
      for (const [tokenId, provider, nextAt, lockedAt] of [
        [activeToken, 'expo', null, null], [disabledToken, 'expo', null, null],
        [null, 'expo', null, null], [activeToken, 'expo', clock.later, null],
        [activeToken, 'expo', null, clock.now], [activeToken, 'PRIVATE_PROVIDER', null, null],
        [activeToken, 'expo', null, clock.stale],
      ]) {
        queueIds.push((await run(`INSERT INTO push_delivery_queue
          (activity_event_id, recipient_user_id, push_token_id, title, body, payload_json,
           provider, next_attempt_at, locked_at)
          VALUES (?, ?, ?, 'PRIVATE_DIAGNOSTIC', 'PRIVATE_DIAGNOSTIC', '{"secret":"PRIVATE_PAYLOAD"}', ?, ?, ?)`,
        [activityId, USER, tokenId, provider, nextAt, lockedAt])).lastID);
      }
      for (const [type, target, status, age] of [
        ['post', null, 'queued', '-8 days'], ['user', USER, 'reviewing', '-2 hours'],
        ['PRIVATE_TARGET', null, 'queued', '-2 hours'],
      ]) {
        reportIds.push((await run(`INSERT INTO safety_reports
          (reporter_id, target_type, target_user_id, source, reason_code, detail, status, created_at)
          VALUES (?, ?, ?, 'PRIVATE_SOURCE', 'PRIVATE_REASON', 'PRIVATE_DIAGNOSTIC', ?, datetime('now', ?))`,
        [USER, type, target, status, age])).lastID);
      }
      for (const [day, route, method, status, count, totalMs, maxMs] of [
        [clock.day, '/api/login', 'PATCH', 4, 19, 21000, 18757],
        [clock.day, '/api/posts', 'PATCH', 2, 3, 9000, 3000],
        [clock.day, '/api/feed-images/preview/sessions/PRIVATE_SESSION', 'PATCH', 2, 2, 21000, 20000],
        [clock.day, '/api/PRIVATE_ROUTE@example.test', 'PATCH', 4, 7, 350, 100],
        [clock.day, '/api/PRIVATE_ROUTE@example.test', 'PRIVATE_METHOD', 4, 2, 50, 25],
        [clock.outside, '/api/login', 'PATCH', 4, 500, 500000, 300000],
      ]) {
        await run(`INSERT INTO api_request_daily_metrics
          (day_key, route_key, method, status_class, request_count, duration_total_ms, duration_max_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [day, route, method, status, count, totalMs, maxMs]);
        metricRows.push([day, route, method]);
      }
      const snapshot = () => all(`SELECT id, status, attempt_count, next_attempt_at, locked_at
        FROM push_delivery_queue WHERE activity_event_id = ? ORDER BY id`, [activityId]);
      const original = await snapshot();
      const data = await read();
      expect(data.push).toMatchObject({ dispatch_enabled: false, marketing_reminders_enabled: false,
        writing_reminders_enabled: false, lock_timeout_minutes: 10 });
      for (const [reason, extra] of Object.entries({ ready: 2, disabled_token: 1, missing_token: 1,
        retry_scheduled: 1, locked: 1, unsupported_provider: 1 })) {
        const count = (rows) => rows.find((row) => row.reason === reason)?.count || 0;
        expect(count(data.push.queued_groups) - count(before.push.queued_groups)).toBe(extra);
      }
      expect(data.safety.open_groups.find((row) => row.status === 'queued' && row.target_type === 'post'))
        .toMatchObject({ unavailable_target_count: 1, overdue_24h_count: 1 });
      expect(data.safety.open_groups.find((row) => row.target_type === 'other')).toMatchObject({ count: 1 });
      expect(data.api.client_error_groups.find((row) => row.category === 'login' && row.method === 'PATCH'))
        .toMatchObject({ status_class: 4, request_count: 19, max_duration_ms: 18757, average_duration_ms: 1105 });
      expect(data.api.client_error_groups.find((row) => row.category === 'other_api' && row.method === 'OTHER'))
        .toMatchObject({ request_count: 2 });
      expect(data.api.slowest_groups[0]).toMatchObject({ category: 'image_rendering', max_duration_ms: 20000,
        request_count: 2, average_duration_ms: 10500 });
      expect(data.api.exact_status_codes_available).toBe(false);
      expect(JSON.stringify(data)).not.toMatch(/PRIVATE_|@example|token_id|user_id|payload_json|route_key/);
      expect(await snapshot()).toEqual(original);
      expect((await all('SELECT enabled FROM push_tokens WHERE id = ?', [activeToken]))[0].enabled).toBe(1);
      expect((await all('SELECT status FROM safety_reports WHERE id = ?', [reportIds[0]]))[0].status).toBe('queued');
    } finally {
      for (const id of queueIds) await run('DELETE FROM push_delivery_queue WHERE id = ?', [id]);
      for (const id of reportIds) await run('DELETE FROM safety_reports WHERE id = ?', [id]);
      if (activityId) await run('DELETE FROM activity_events WHERE id = ?', [activityId]);
      for (const id of [activeToken, disabledToken].filter(Boolean)) await run('DELETE FROM push_tokens WHERE id = ?', [id]);
      for (const params of metricRows) await run('DELETE FROM api_request_daily_metrics WHERE day_key = ? AND route_key = ? AND method = ?', params);
    }
  });

  test('records success and rejection without storing queries or credentials', async ({ request }) => {
    await request.get(`/api/ops/v1/users/${USER}`, { headers: auth() });
    await request.get('/api/ops/v1/users?search=PRIVATE_QUERY&limit=101', { headers: auth() });
    const logs = await all('SELECT * FROM ops_audit_events WHERE credential_id = ? ORDER BY id', [credentialId]);
    expect(logs).toHaveLength(2);
    expect(logs.map((item) => item.status)).toEqual([200, 400]);
    expect(logs[0].target_user_id).toBe(USER);
    expect(JSON.stringify(logs).includes(token)).toBe(false);
    expect(JSON.stringify(logs)).not.toContain('PRIVATE_QUERY');
    expect((await all('SELECT last_used_at FROM ops_credentials WHERE id = ?', [credentialId]))[0].last_used_at).toBeTruthy();
  });

  test('fails closed before releasing data when audit storage is unavailable', async ({ request }) => {
    await run('ALTER TABLE ops_audit_events RENAME TO ops_audit_unavailable');
    try {
      const response = await request.get('/api/ops/v1/users', { headers: auth() });
      expect(response.status()).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false, code: 'OPS_AUDIT_UNAVAILABLE' });
      expect(await response.text()).not.toContain('ops_fixture_reader');
    } finally { await run('ALTER TABLE ops_audit_unavailable RENAME TO ops_audit_events'); }
  });

  test('serves MCP through authenticated stateless HTTP and rechecks revocation', async ({ request }) => {
    const client = new Client({ name: 'ops-test-http', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3100/api/ops/v1/mcp'),
      { requestInit: { headers: auth() } });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools).toHaveLength(5);
      expect(tools.tools.every((item) => item.annotations.readOnlyHint)).toBe(true);
      const result = await client.callTool({ name: 'get_user_summary', arguments: { user_id: USER } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent.user.id).toBe(USER);
      expect((await client.callTool({ name: 'delete_user', arguments: { user_id: USER } })).isError).toBe(true);
      await run('UPDATE ops_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?', [credentialId]);
      await expect(client.callTool({ name: 'get_user_summary', arguments: { user_id: USER } })).rejects.toThrow();
    } finally { await client.close(); }
    const originDenied = await request.post('/api/ops/v1/mcp', { headers: { ...auth(), Origin: 'https://untrusted.invalid' }, data: {} });
    expect(originDenied.status()).toBe(403);
  });

  test('provides working stdio MCP and CLI clients with a private token file', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'glsoop-ops-test-'));
    const file = path.join(directory, 'credential');
    fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
    const env = { PATH: process.env.PATH, GLSOOP_OPS_BASE_URL: 'http://127.0.0.1:3100', GLSOOP_OPS_TOKEN_FILE: file };
    const client = new Client({ name: 'ops-test-stdio', version: '1.0.0' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--use-env-proxy', path.join(ROOT, 'tools/glsoop-ops/stdio.js')], env }));
      const result = await client.callTool({ name: 'get_user_summary', arguments: { user_id: USER } });
      expect(result.structuredContent.user.id).toBe(USER);
      const output = await execFileAsync(process.execPath, ['--use-env-proxy', 'tools/glsoop-ops/cli.js', 'get_user_activity', '--user_id', String(USER)], { cwd: ROOT, env });
      expect(JSON.parse(output.stdout).posts.retained_total).toBe(1);
      expect(output.stdout.includes(token)).toBe(false);
    } finally { await client.close(); fs.rmSync(directory, { recursive: true }); }
  });

  test('operator provisions and revokes credentials without printing or overwriting them', async ({ request }) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'glsoop-ops-operator-'));
    const file = path.join(directory, 'local.token');
    const env = { PATH: process.env.PATH, DB_PATH };
    const execute = (args) => execFileAsync(process.execPath, ['scripts/ops-account.js', ...args], { cwd: ROOT, env });
    try {
      const created = await execute(['create-account', '--name', `operator-${crypto.randomUUID()}`]);
      const [row] = await all('SELECT id FROM ops_accounts WHERE name LIKE ? ORDER BY id DESC LIMIT 1', ['operator-%']);
      accounts.push(row.id);
      expect(created.stdout).not.toContain('gops_');
      await execute(['issue-credential', '--account-id', String(row.id), '--label', 'local', '--out', file]);
      const cloudFile = path.join(directory, 'cloud.token');
      await execute(['issue-credential', '--account-id', String(row.id), '--label', 'cloud', '--out', cloudFile]);
      const cloudValue = fs.readFileSync(cloudFile, 'utf8').trim();
      const value = fs.readFileSync(file, 'utf8').trim();
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect((await request.get('/api/ops/v1/users', { headers: auth(value) })).status()).toBe(200);
      await expect(execute(['issue-credential', '--account-id', String(row.id), '--label', 'local', '--out', file])).rejects.toThrow();
      expect(fs.readFileSync(file, 'utf8').trim() === value).toBe(true);
      const listing = await execute(['list']);
      expect(listing.stdout.includes(value)).toBe(false);
      expect(listing.stdout).not.toContain('token_hash');
      const [issued] = await all("SELECT id FROM ops_credentials WHERE account_id = ? AND label = 'local'", [row.id]);
      await execute(['revoke-credential', '--credential-id', issued.id]);
      expect((await request.get('/api/ops/v1/users', { headers: auth(value) })).status()).toBe(401);
      expect((await request.get('/api/ops/v1/users', { headers: auth(cloudValue) })).status()).toBe(200);
      await execute(['set-scopes', '--account-id', String(row.id), '--scopes', 'overview:read']);
      expect((await request.get('/api/ops/v1/users', { headers: auth(cloudValue) })).status()).toBe(403);
      expect((await request.get('/api/ops/v1/overview', { headers: auth(cloudValue) })).status()).toBe(200);
      await execute(['disable-account', '--account-id', String(row.id)]);
      expect((await request.get('/api/ops/v1/overview', { headers: auth(cloudValue) })).status()).toBe(401);
    } finally { fs.rmSync(directory, { recursive: true }); }
  });

  test('client refuses public HTTP, redirects and non-private credential files', async () => {
    const { createOpsClient } = require('../../tools/glsoop-ops/client');
    expect(() => createOpsClient({ GLSOOP_OPS_BASE_URL: 'http://example.com', GLSOOP_OPS_TOKEN: token })).toThrow();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'glsoop-ops-permissions-'));
    const file = path.join(directory, 'credential');
    fs.writeFileSync(file, token, { mode: 0o644 });
    try {
      expect(() => createOpsClient({ GLSOOP_OPS_TOKEN_FILE: file })).toThrow();
      fs.chmodSync(file, 0o600);
      const link = path.join(directory, 'symlink');
      fs.symlinkSync(file, link);
      expect(() => createOpsClient({ GLSOOP_OPS_TOKEN_FILE: link })).toThrow();
    } finally { fs.rmSync(directory, { recursive: true }); }
    let redirected = false;
    const server = http.createServer((req, res) => {
      if (req.url === '/unexpected') { redirected = true; res.end('{}'); }
      else res.writeHead(302, { Location: '/unexpected' }).end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const execute = createOpsClient({ GLSOOP_OPS_BASE_URL: `http://127.0.0.1:${server.address().port}`, GLSOOP_OPS_TOKEN: token });
      await expect(execute('get_overview', {})).rejects.toThrow('connection failed');
      expect(redirected).toBe(false);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });

  test('keeps the operations API disabled unless explicitly enabled', async () => {
    const script = `
      const express = require('express');
      const app = express(); app.use('/api/ops/v1', require('./routes/opsRoutes'));
      const server = app.listen(0, '127.0.0.1', async () => {
        try {
          const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/ops/v1/users');
          if (response.status !== 404) process.exitCode = 1;
        } finally { server.close(() => require('./db').close()); }
      });`;
    await execFileAsync(process.execPath, ['-e', script], {
      cwd: ROOT, env: { PATH: process.env.PATH, DB_PATH, DB_AUTOINIT: 'false', OPS_API_ENABLED: 'false' },
    });
  });

  test('uses the configured environment proxy for the cloud query command', async () => {
    let proxyUsed = false;
    const target = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, authenticated: req.headers.authorization === `Bearer ${token}` }));
    });
    await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
    const proxy = http.createServer((req, res) => {
      proxyUsed = true;
      const destination = new URL(req.url);
      if (destination.origin !== `http://127.0.0.1:${target.address().port}`) return res.writeHead(403).end();
      const forwarded = http.request(destination, { method: req.method, headers: req.headers }, (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(res);
      });
      forwarded.on('error', () => res.writeHead(502).end());
      req.pipe(forwarded);
    });
    proxy.on('connect', (req, socket, head) => {
      proxyUsed = true;
      if (req.url !== `127.0.0.1:${target.address().port}`) return socket.destroy();
      const upstream = net.connect(target.address().port, '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream); upstream.pipe(socket);
      });
      socket.on('error', () => upstream.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const result = await execFileAsync(process.execPath,
        ['--use-env-proxy', 'tools/glsoop-ops/cli.js', 'get_overview'], {
          cwd: ROOT, env: { PATH: process.env.PATH, GLSOOP_OPS_TOKEN: token,
            GLSOOP_OPS_BASE_URL: `http://127.0.0.1:${target.address().port}`,
            HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: '' },
        });
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, authenticated: true });
      expect(proxyUsed).toBe(true);
      expect(result.stdout.includes(token)).toBe(false);
    } finally {
      await new Promise((resolve) => proxy.close(resolve));
      await new Promise((resolve) => target.close(resolve));
    }
  });

  test('uses fixed route labels for operations metrics instead of user input', async ({ request }) => {
    await request.get('/api/ops/v1/PRIVATE_PATH?search=PRIVATE_QUERY', { headers: auth() });
    await expect.poll(async () => (await all("SELECT route_key FROM api_request_daily_metrics WHERE route_key = '/api/ops/unknown' AND method = 'GET'")).length).toBe(1);
    expect((await all("SELECT route_key FROM api_request_daily_metrics WHERE route_key LIKE '%PRIVATE_%'")).length).toBe(0);
  });

  test('rate limits an individual credential', async ({ request }) => {
    const headers = { ...auth(), 'X-Forwarded-For': '203.0.113.42' };
    for (let i = 0; i < 60; i++) {
      expect((await request.get('/api/ops/v1/unknown', { headers })).status()).toBe(404);
    }
    const response = await request.get('/api/ops/v1/users', { headers });
    expect(response.status()).toBe(429);
    expect(response.headers()['retry-after']).toBeTruthy();
  });
});
