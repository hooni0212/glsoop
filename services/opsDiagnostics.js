const { allAsync } = require('../utils/questService');

// Return fixed categories, never stored route text (which may contain identifiers
// or attacker-supplied paths). No new raw request data is collected here.
const API_CATEGORY_SQL = `CASE
  WHEN route_key IN ('/api/login', '/api/login/reactivate') THEN 'login'
  WHEN route_key = '/api/signup' THEN 'signup'
  WHEN route_key IN ('/api/verify-email', '/api/verify-email/resend') THEN 'email_verification'
  WHEN route_key IN ('/api/password-reset', '/api/password-reset/validate', '/api/password-reset-request') THEN 'password_reset'
  WHEN route_key LIKE '/api/ops/%' THEN 'operations'
  WHEN route_key LIKE '/api/admin/%' THEN 'admin'
  WHEN route_key = '/api/ux-events' THEN 'analytics'
  WHEN route_key LIKE '/api/feed-images/%' THEN 'image_rendering'
  WHEN route_key = '/api/search' THEN 'search'
  WHEN route_key = '/api/runtime-config' THEN 'runtime'
  WHEN route_key LIKE '/api/users/%' THEN 'public_profiles'
  WHEN route_key LIKE '/api/bookmarks/%' THEN 'bookmarks'
  WHEN route_key LIKE '/api/photo-save/%' THEN 'photo_save'
  WHEN route_key LIKE '/api/cosmetics/%' THEN 'cosmetics'
  WHEN route_key LIKE '/api/monetization/%' THEN 'monetization'
  WHEN route_key = '/api/posts' OR route_key LIKE '/api/posts/%' THEN 'posts'
  WHEN route_key = '/api/drafts' OR route_key LIKE '/api/drafts/%' THEN 'drafts'
  WHEN route_key = '/api/me' OR route_key LIKE '/api/me/%' THEN 'account'
  WHEN route_key LIKE '/api/growth/%' OR route_key LIKE '/api/quests/%'
    OR route_key LIKE '/api/writing-events/%' THEN 'growth'
  WHEN route_key LIKE '/api/push/%' OR route_key LIKE '/api/notifications/%' THEN 'notifications'
  ELSE 'other_api' END`;

const METHOD_SQL = `CASE WHEN method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')
  THEN method ELSE 'OTHER' END`;

function lockTimeoutMinutes(env) {
  const parsed = Number.parseInt(env.PUSH_LOCK_TIMEOUT_MINUTES, 10);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(60, parsed)) : 10;
}

async function fetchOpsDiagnostics(period, env = process.env) {
  const timeout = lockTimeoutMinutes(env);
  const [safety, queue, api] = await Promise.all([
    allAsync(`SELECT status,
        CASE WHEN target_type IN ('post', 'user') THEN target_type ELSE 'other' END AS target_type,
        COUNT(*) AS count,
        SUM(CASE WHEN created_at < datetime('now', '-24 hours') THEN 1 ELSE 0 END) AS overdue_24h_count,
        SUM(CASE
          WHEN target_type = 'post' AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.id = sr.target_post_id) THEN 1
          WHEN target_type = 'user' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = sr.target_user_id) THEN 1
          ELSE 0 END) AS unavailable_target_count,
        MIN(created_at) AS oldest_created_at
      FROM safety_reports sr WHERE status IN ('queued', 'reviewing')
      GROUP BY status, 2 ORDER BY status, 2`),
    allAsync(`SELECT CASE
        WHEN COALESCE(q.provider, '') != 'expo' THEN 'unsupported_provider'
        WHEN pt.id IS NULL THEN 'missing_token'
        WHEN COALESCE(pt.enabled, 0) != 1 THEN 'disabled_token'
        WHEN q.next_attempt_at > CURRENT_TIMESTAMP THEN 'retry_scheduled'
        WHEN q.locked_at >= datetime('now', ?) THEN 'locked'
        ELSE 'ready' END AS reason,
        COUNT(*) AS count, MIN(q.created_at) AS oldest_created_at,
        SUM(CASE WHEN q.attempt_count > 0 THEN 1 ELSE 0 END) AS previously_attempted_count
      FROM push_delivery_queue q LEFT JOIN push_tokens pt ON pt.id = q.push_token_id
      WHERE q.status = 'queued' GROUP BY 1 ORDER BY 1`, [`-${timeout} minutes`]),
    allAsync(`SELECT ${API_CATEGORY_SQL} AS category, ${METHOD_SQL} AS method,
        CASE WHEN status_class IN (1, 2, 3, 4, 5) THEN status_class ELSE 0 END AS status_class,
        SUM(request_count) AS request_count, SUM(duration_total_ms) AS duration_total_ms,
        MAX(duration_max_ms) AS max_duration_ms
      FROM api_request_daily_metrics
      WHERE day_key >= date(?, '+9 hours') AND day_key < date(?, '+9 hours')
      GROUP BY 1, 2, 3`, [period.current_start, period.current_end]),
  ]);

  const groups = api.map(({ duration_total_ms: totalMs, ...row }) => ({
    ...row, average_duration_ms: row.request_count > 0 ? Math.round(totalMs / row.request_count) : 0,
  }));
  const byErrors = groups.filter((row) => row.status_class === 4 && row.request_count > 0)
    .sort((a, b) => b.request_count - a.request_count || a.category.localeCompare(b.category) || a.method.localeCompare(b.method));
  const byLatency = groups.filter((row) => row.request_count > 0)
    .sort((a, b) => b.max_duration_ms - a.max_duration_ms || a.category.localeCompare(b.category) || a.method.localeCompare(b.method));

  return {
    safety: { open_groups: safety },
    push: {
      dispatch_enabled: env.PUSH_DISPATCH_ENABLED === 'true',
      marketing_reminders_enabled: env.MARKETING_PUSH_REMINDER_ENABLED === 'true',
      writing_reminders_enabled: env.WRITING_PROJECT_PUSH_REMINDER_ENABLED === 'true',
      lock_timeout_minutes: timeout,
      queued_groups: queue,
    },
    api: {
      client_error_groups: byErrors.slice(0, 10),
      client_error_group_count: byErrors.length,
      slowest_groups: byLatency.slice(0, 10),
      group_count: groups.length,
      exact_status_codes_available: false,
    },
    definitions: {
      safety: '현재 열린 신고를 상태·대상 종류로 집계. 대상 부재는 삭제·변경 가능성을 뜻하며 허위 신고나 자동 종결 근거가 아닙니다.',
      push: '현재 queued 행을 provider → 토큰 존재/활성 → 재시도 예정 → 잠금 → ready 순서로 중복 없이 분류. ready는 발송 조건만 충족하며 실제 발송이나 동의를 보장하지 않습니다.',
      api: 'overview와 같은 KST 기간의 서버 계측. 고정 경로 분류·메서드·상태 대역별 상위 10개이며 4xx의 정확한 코드·실제 이용자 여부·공격 여부와 개별 지연 원인은 확인할 수 없습니다. other_api는 미분류이며 악성 요청을 뜻하지 않습니다.',
      time: '신고·대기열·실행 설정은 조회 시점 스냅샷입니다. API는 오늘 부분 집계를 포함하며 개별 집계 조회 사이에 상태가 바뀔 수 있습니다.',
    },
  };
}

module.exports = { fetchOpsDiagnostics };
