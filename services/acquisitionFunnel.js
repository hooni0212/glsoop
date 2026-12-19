const { all } = require('../utils/dbAsync');

// Only first-party web landing sessions are the denominator. Server-confirmed
// new users and their actual lifetime first post supply the later stages;
// browser success events and native/store clicks cannot inflate them.
async function fetchAcquisitionFunnel({ days = 7, campaign = null, now = new Date() } = {}) {
  const safeDays = Number(days) === 30 ? 30 : 7;
  const end = now.toISOString();
  const start = new Date(now.getTime() - safeDays * 86400000).toISOString();
  const campaignFilter = typeof campaign === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(campaign)
    ? campaign : null;
  const [result] = await all(`
    WITH visits AS (
      SELECT anonymous_id, session_id,
        COALESCE(json_extract(properties_json, '$.utm_campaign'), '') AS campaign,
        MIN(datetime(created_at)) AS landed_at
      FROM ux_events
      WHERE event_name = 'landing_view' AND source = 'web_client'
        AND anonymous_id IS NOT NULL AND session_id IS NOT NULL
        AND datetime(created_at) >= datetime(?) AND datetime(created_at) <= datetime(?)
        AND json_valid(properties_json)
        AND (? IS NULL OR json_extract(properties_json, '$.utm_campaign') = ?)
        AND (user_id IS NULL OR user_id IN (SELECT id FROM users WHERE COALESCE(is_admin, 0) = 0))
      GROUP BY anonymous_id, session_id, campaign
    ), first_posts AS (
      SELECT user_id, MIN(datetime(created_at)) AS first_post_at FROM posts GROUP BY user_id
    ), linked_users AS (
      SELECT v.anonymous_id, v.session_id, v.campaign, a.user_id, a.verified_at, p.first_post_at
      FROM visits v JOIN user_acquisition_contexts a
        ON a.anonymous_id = v.anonymous_id AND a.session_id = v.session_id
        AND COALESCE(json_extract(a.properties_json, '$.utm_campaign'), '') = v.campaign
        AND datetime(a.verified_at) >= v.landed_at AND datetime(a.verified_at) <= datetime(?)
      JOIN users u ON u.id = a.user_id AND COALESCE(u.is_admin, 0) = 0
      LEFT JOIN first_posts p ON p.user_id = a.user_id
    )
    SELECT
      (SELECT COUNT(*) FROM visits) AS landing_sessions,
      (SELECT COUNT(*) FROM visits v WHERE EXISTS (
        SELECT 1 FROM ux_events e WHERE e.source = 'web_client' AND e.event_name = 'today_prompt_view'
          AND e.anonymous_id = v.anonymous_id AND e.session_id = v.session_id
          AND datetime(e.created_at) >= v.landed_at AND datetime(e.created_at) <= datetime(?)
          AND json_valid(e.properties_json) AND json_extract(e.properties_json, '$.prompt_key') IS NOT NULL
          AND COALESCE(json_extract(e.properties_json, '$.utm_campaign'), '') = v.campaign
      )) AS prompt_view_sessions,
      (SELECT COUNT(*) FROM visits v WHERE EXISTS (
        SELECT 1 FROM ux_events e JOIN ux_events view
          ON view.anonymous_id = e.anonymous_id AND view.session_id = e.session_id
          AND view.source = 'web_client' AND view.event_name = 'today_prompt_view'
          AND datetime(view.created_at) >= v.landed_at AND datetime(view.created_at) <= datetime(e.created_at)
          AND json_valid(view.properties_json) AND json_extract(view.properties_json, '$.prompt_key') = json_extract(e.properties_json, '$.prompt_key')
          AND COALESCE(json_extract(view.properties_json, '$.utm_campaign'), '') = v.campaign
        WHERE e.source = 'web_client' AND e.event_name = 'today_prompt_start'
          AND e.anonymous_id = v.anonymous_id AND e.session_id = v.session_id
          AND datetime(e.created_at) >= v.landed_at AND datetime(e.created_at) <= datetime(?)
          AND json_valid(e.properties_json) AND json_extract(e.properties_json, '$.prompt_key') IS NOT NULL
          AND COALESCE(json_extract(e.properties_json, '$.utm_campaign'), '') = v.campaign
      )) AS prompt_start_sessions,
      (SELECT COUNT(*) FROM visits v WHERE EXISTS (
        SELECT 1 FROM linked_users u WHERE u.anonymous_id = v.anonymous_id AND u.session_id = v.session_id AND u.campaign = v.campaign
      )) AS verified_sessions,
      (SELECT COUNT(*) FROM visits v WHERE EXISTS (
        SELECT 1 FROM linked_users u WHERE u.anonymous_id = v.anonymous_id AND u.session_id = v.session_id AND u.campaign = v.campaign
          AND u.first_post_at >= datetime(u.verified_at) AND u.first_post_at <= datetime(?)
      )) AS first_post_sessions,
      (SELECT COUNT(DISTINCT user_id) FROM linked_users) AS verified_users,
      (SELECT COUNT(DISTINCT user_id) FROM linked_users WHERE datetime(verified_at, '+24 hours') <= datetime(?)) AS matured_24h_users,
      (SELECT COUNT(DISTINCT user_id) FROM linked_users WHERE datetime(verified_at, '+24 hours') <= datetime(?)
        AND first_post_at >= datetime(verified_at) AND first_post_at <= datetime(verified_at, '+24 hours')) AS first_post_24h_users
  `, [start, end, campaignFilter, campaignFilter, end, end, end, end, end, end]);
  const metrics = Object.fromEntries(Object.entries(result).map(([key, value]) => [key, Number(value || 0)]));
  return { ...metrics, days: safeDays, campaign: campaignFilter, start, end,
    pending_24h_users: metrics.verified_users - metrics.matured_24h_users,
    first_post_24h_rate: metrics.matured_24h_users > 0
      ? metrics.first_post_24h_users / metrics.matured_24h_users * 100 : null,
    rate_unit: 'percent',
    definition: '동일 익명 ID·세션·캠페인의 웹 방문과 서버 확정 신규 인증/실제 첫 글. 스토어 설치·다른 기기 전환은 연결하지 않음.' };
}

module.exports = { fetchAcquisitionFunnel };
