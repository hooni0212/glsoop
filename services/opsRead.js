const { getAsync, allAsync, runAsync } = require('../utils/questService');
const { fetchAdminOverview, buildOverviewPeriod } = require('../utils/adminOverview');
const { OpsError, refreshOpsIdentity, withOpsAudit } = require('../utils/opsAccess');
const { fetchOpsDiagnostics } = require('./opsDiagnostics');

const OPERATIONS = Object.freeze({
  get_overview: 'overview:read', search_users: 'users:read', get_user_summary: 'users:read',
  get_user_activity: 'users:read', list_operational_alerts: 'alerts:read',
});

function integer(value, fallback, min, max) {
  if (value === undefined && fallback !== null) return fallback;
  if (!/^[0-9]+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new OpsError(400, 'OPS_INVALID_ARGUMENT', '숫자 인자의 범위가 올바르지 않습니다.');
  }
  return Number(value);
}

function daysArg(value) {
  const days = integer(value, 7, 7, 30);
  if (![7, 30].includes(days)) throw new OpsError(400, 'OPS_INVALID_ARGUMENT', '기간은 7일 또는 30일입니다.');
  return days;
}

function enumArg(value, fallback, values) {
  if (value === undefined) return fallback;
  if (!values.includes(value)) throw new OpsError(400, 'OPS_INVALID_ARGUMENT', '지원하지 않는 필터입니다.');
  return value;
}

function timestamp(value) {
  if (!value) return null;
  const parsed = new Date(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function mapUser(row) {
  return { id: row.id, nickname: row.nickname || null, is_verified: Boolean(row.is_verified),
    account_status: row.account_status, created_at: timestamp(row.created_at),
    created_at_note: '기존 계정의 가입 시각은 과거 기록으로 보정되었을 수 있습니다.' };
}

const USER_COLUMNS = 'u.id, u.nickname, u.is_verified, u.account_status, u.created_at';

async function readUsers(args) {
  const page = integer(args.page, 1, 1, 10000);
  const limit = integer(args.limit, 25, 1, 100);
  const filter = enumArg(args.filter, 'all', ['all', 'verified', 'unverified', 'no_posts']);
  const where = ['COALESCE(u.is_admin, 0) = 0'];
  const params = [];
  if (args.search !== undefined) {
    if (typeof args.search !== 'string' || args.search.trim().length < 2 || args.search.length > 80) {
      throw new OpsError(400, 'OPS_INVALID_ARGUMENT', '검색어는 2~80자로 입력해주세요.');
    }
    // Nickname-only literal search; no email/name lookup or wildcard expansion.
    where.push("u.nickname LIKE ? ESCAPE '\\'");
    params.push(`%${args.search.trim().replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (filter === 'verified') where.push('COALESCE(u.is_verified, 0) = 1');
  if (filter === 'unverified') where.push('COALESCE(u.is_verified, 0) = 0');
  if (filter === 'no_posts') where.push('NOT EXISTS (SELECT 1 FROM posts p WHERE p.user_id = u.id)');
  const clause = where.join(' AND ');
  const total = await getAsync(`SELECT COUNT(*) AS count FROM users u WHERE ${clause}`, params);
  const rows = await allAsync(`SELECT ${USER_COLUMNS} FROM users u WHERE ${clause}
    ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
  return { users: rows.map(mapUser), total: total.count, page, page_size: limit,
    definitions: { search: '닉네임 부분 일치', no_posts: '현재 보관된 게시글이 없는 계정. 과거 작성 후 삭제한 계정도 포함됩니다.' } };
}

async function readUser(id) {
  const row = await getAsync(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = ? AND COALESCE(u.is_admin, 0) = 0`, [id]);
  if (!row) throw new OpsError(404, 'OPS_USER_NOT_FOUND', '조회할 사용자를 찾을 수 없습니다.');
  return { user: mapUser(row) };
}

async function readActivity(id, args) {
  await readUser(id);
  const days = daysArg(args.days);
  const now = new Date();
  const period = buildOverviewPeriod(days, now);
  const posts = await getAsync(`SELECT COUNT(*) AS count, MIN(created_at) AS first_at, MAX(created_at) AS last_at,
    SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS period_count
    FROM posts WHERE user_id = ?`, [period.current_start, period.current_end, id]);
  const events = await getAsync(`SELECT COUNT(*) AS count, COUNT(DISTINCT date(created_at, '+9 hours')) AS active_days,
    MAX(created_at) AS last_at FROM ux_events WHERE user_id = ? AND created_at >= ? AND created_at < ?`,
  [id, period.current_start, period.current_end]);
  return { user_id: id, timezone: 'Asia/Seoul', period: { days, start: timestamp(period.current_start), end_exclusive: timestamp(period.current_end) },
    posts: { retained_total: posts.count, period_count: posts.period_count || 0,
      first_retained_at: timestamp(posts.first_at), last_retained_at: timestamp(posts.last_at) },
    activity: { recorded_event_count: events.count, recorded_active_days: events.active_days,
      last_recorded_at: timestamp(events.last_at) },
    definitions: { activity: '수집된 UX 이벤트 기준. 0건은 실제 미접속을 확정하지 않습니다.',
      posts: '현재 보관된 글의 개수와 작성 시각. 삭제된 글과 초안은 포함하지 않습니다.' } };
}

async function readAlerts(args) {
  const status = enumArg(args.status, 'open', ['open', 'resolved']);
  const limit = integer(args.limit, 25, 1, 100);
  const page = integer(args.page, 1, 1, 10000);
  // Free text/context may contain PII. Only machine codes and state leave this API.
  const alerts = await allAsync(`SELECT id, domain, level, code, status, created_at, updated_at, resolved_at
    FROM admin_operational_alerts WHERE status = ? ORDER BY id DESC LIMIT ? OFFSET ?`, [status, limit, (page - 1) * limit]);
  const total = await getAsync('SELECT COUNT(*) AS count FROM admin_operational_alerts WHERE status = ?', [status]);
  return { alerts, total: total.count, page, page_size: limit,
    definitions: { details: '알림 제목·본문·context는 개인정보 최소화를 위해 제외합니다.' } };
}

async function executeOpsRead(identity, operation, args = {}, context = {}) {
  const scope = OPERATIONS[operation];
  const candidate = args?.user_id;
  const safeTarget = ['get_user_summary', 'get_user_activity'].includes(operation) && /^[1-9]\d*$/.test(String(candidate))
    && Number.isSafeInteger(Number(candidate)) ? Number(candidate) : null;
  return withOpsAudit({ identity, operation: scope ? operation : 'unknown', targetUserId: safeTarget, ...context }, async () => {
    if (!scope) throw new OpsError(404, 'OPS_OPERATION_NOT_FOUND', '지원하지 않는 조회입니다.');
    await refreshOpsIdentity(identity, scope);
    const allowed = {
      get_overview: ['days'], search_users: ['search', 'filter', 'page', 'limit'],
      get_user_summary: ['user_id'], get_user_activity: ['user_id', 'days'],
      list_operational_alerts: ['status', 'page', 'limit'],
    }[operation];
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some((key) => !allowed.includes(key))) {
      throw new OpsError(400, 'OPS_INVALID_ARGUMENT', '지원하지 않는 인자입니다.');
    }
    let payload;
    switch (operation) {
      case 'get_overview': {
        payload = await fetchAdminOverview({ days: daysArg(args.days) });
        payload.diagnostics = await fetchOpsDiagnostics(payload.period);
        payload.data_quality = {
          activity: '수집된 이벤트 기준이며 계측 누락 가능성이 있습니다. 이벤트 0건은 실제 미접속을 확정하지 않습니다.',
          signup_time: '기존 계정의 가입 시각은 과거 기록으로 보정되었을 수 있습니다.',
          zero_denominator_rates: '기존 관리자 지표와 동일하게 분모가 0이면 비율이 0으로 표시됩니다. 분모가 0인 값은 관찰 대상 없음으로 해석하세요.',
          current_period: '오늘 KST를 포함한 기간이며 오늘 수치는 조회 시각까지의 부분 집계입니다.',
        };
        break;
      }
      case 'search_users': payload = await readUsers(args); break;
      case 'get_user_summary': payload = await readUser(integer(args.user_id, null, 1, Number.MAX_SAFE_INTEGER)); break;
      case 'get_user_activity': payload = await readActivity(integer(args.user_id, null, 1, Number.MAX_SAFE_INTEGER), args); break;
      case 'list_operational_alerts': payload = await readAlerts(args); break;
    }
    await runAsync('UPDATE ops_credentials SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [identity.credentialId]);
    return { ok: true, generated_at: new Date().toISOString(), ...payload };
  });
}

module.exports = { OPERATIONS, executeOpsRead };
