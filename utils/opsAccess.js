const crypto = require('node:crypto');
const { getAsync, allAsync, runAsync } = require('./questService');

const OPS_SCOPES = Object.freeze(['overview:read', 'users:read', 'alerts:read']);

class OpsError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function parseScopes(raw) {
  let scopes;
  try { scopes = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { scopes = null; }
  if (!Array.isArray(scopes) || scopes.length === 0 ||
      scopes.some((scope) => !OPS_SCOPES.includes(scope))) {
    throw new OpsError(403, 'OPS_INVALID_SCOPES', '운영 계정의 권한 설정이 올바르지 않습니다.');
  }
  return [...new Set(scopes)];
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function requireActiveCredential(row) {
  if (!row || row.enabled !== 1 || row.revoked_at ||
      !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) {
    throw new OpsError(401, 'OPS_INVALID_CREDENTIAL', '운영 인증 정보가 유효하지 않습니다.');
  }
  return { accountId: row.account_id, credentialId: row.id, scopes: parseScopes(row.scopes_json) };
}

const CREDENTIAL_SQL = `SELECT c.id, c.account_id, c.expires_at, c.revoked_at,
  a.enabled, a.scopes_json FROM ops_credentials c JOIN ops_accounts a ON a.id = c.account_id`;

async function authenticateOps(header) {
  // Cookie sessions and regular user/admin JWTs are intentionally unsupported.
  const match = typeof header === 'string' && /^Bearer (gops_[A-Za-z0-9_-]{43})$/i.exec(header);
  if (!match) throw new OpsError(401, 'OPS_AUTH_REQUIRED', '운영 전용 Bearer 인증이 필요합니다.');
  return requireActiveCredential(await getAsync(`${CREDENTIAL_SQL} WHERE c.token_hash = ?`, [tokenHash(match[1])]));
}

async function refreshOpsIdentity(identity, scope) {
  const fresh = requireActiveCredential(await getAsync(`${CREDENTIAL_SQL} WHERE c.id = ? AND c.account_id = ?`,
    [identity.credentialId, identity.accountId]));
  if (!fresh.scopes.includes(scope)) {
    throw new OpsError(403, 'OPS_SCOPE_REQUIRED', '이 조회에 필요한 권한이 없습니다.');
  }
  return fresh;
}

async function withOpsAudit({ identity, operation, targetUserId = null, transport = 'rest', requestId }, execute) {
  let audit;
  try {
    audit = await runAsync(`INSERT INTO ops_audit_events
      (request_id, account_id, credential_id, operation, target_user_id, transport)
      VALUES (?, ?, ?, ?, ?, ?)`, [requestId || crypto.randomUUID(), identity?.accountId || null,
      identity?.credentialId || null, operation, targetUserId, transport]);
  } catch {
    throw new OpsError(503, 'OPS_AUDIT_UNAVAILABLE', '운영 접근 기록을 저장할 수 없습니다.');
  }
  let value;
  let failure;
  try { value = await execute(); } catch (error) { failure = error; }
  try {
    await runAsync(`UPDATE ops_audit_events SET status = ?, code = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [failure ? (failure.status || 500) : 200, failure ? (failure.code || 'OPS_INTERNAL_ERROR') : null, audit.lastID]);
  } catch {
    throw new OpsError(503, 'OPS_AUDIT_UNAVAILABLE', '운영 접근 기록을 저장할 수 없습니다.');
  }
  if (failure) throw failure;
  return value;
}

async function createOpsAccount({ name, scopes = OPS_SCOPES }) {
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{2,63}$/.test(name)) {
    throw new Error('Account name must use 3-64 lowercase letters, digits or hyphens.');
  }
  const result = await runAsync('INSERT INTO ops_accounts (name, scopes_json) VALUES (?, ?)',
    [name, JSON.stringify(parseScopes(scopes))]);
  return { id: result.lastID, name, scopes: parseScopes(scopes) };
}

async function issueOpsCredential({ accountId, label, days = 30 }) {
  if (!Number.isSafeInteger(accountId) || accountId < 1 || !Number.isInteger(days) || days < 1 || days > 90 ||
      typeof label !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(label)) {
    throw new Error('Use a valid account ID, label and expiry of 1-90 days.');
  }
  const account = await getAsync('SELECT enabled, scopes_json FROM ops_accounts WHERE id = ?', [accountId]);
  if (!account || account.enabled !== 1) throw new Error('Account is missing or disabled.');
  parseScopes(account.scopes_json);
  const token = `gops_${crypto.randomBytes(32).toString('base64url')}`;
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
  await runAsync(`INSERT INTO ops_credentials (id, account_id, label, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)`,
    [id, accountId, label, tokenHash(token), expiresAt]);
  return { id, account_id: accountId, label, expires_at: expiresAt, token };
}

async function listOpsAccounts() {
  const accounts = await allAsync('SELECT id, name, scopes_json, enabled, created_at FROM ops_accounts ORDER BY id');
  const credentials = await allAsync(`SELECT id, account_id, label, expires_at, revoked_at, created_at, last_used_at
    FROM ops_credentials ORDER BY created_at, id`);
  return accounts.map(({ scopes_json, ...account }) => ({ ...account, scopes: parseScopes(scopes_json),
    credentials: credentials.filter((item) => item.account_id === account.id) }));
}

module.exports = { OPS_SCOPES, OpsError, parseScopes, authenticateOps, refreshOpsIdentity,
  withOpsAudit, createOpsAccount, issueOpsCredential, listOpsAccounts };
