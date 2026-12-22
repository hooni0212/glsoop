// Writing-event context and first-post activation belong to the post domain.
// Persistence runs on the caller's SQLite connection/transaction; do not open
// another connection or commit a transaction from this service.
const { get: dbGetAsync, run: dbRunAsync } = require('../utils/dbAsync');
const { logUxEvent } = require('../utils/uxEvents');
const { buildWritingEventContext, getWritingEventDefinition } = require('../utils/dailyWritingCampaign');

function normalizeContextText(value, maxLength = 160) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized) return null;
  return normalized.slice(0, maxLength);
}

function parseWritingEventContext(body = {}) {
  const raw =
    body.writing_event_context ||
    body.writingEventContext ||
    body.campaign_context ||
    body.campaignContext ||
    null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const eventKey = normalizeContextText(raw.event_key ?? raw.eventKey ?? raw.campaign_key ?? raw.campaignKey);
  const promptKey = normalizeContextText(raw.prompt_key ?? raw.promptKey ?? raw.campaignPromptKey);
  if (!eventKey || !promptKey) return null;

  const event = getWritingEventDefinition(eventKey);
  if (!event) {
    const error = new Error('유효하지 않은 글쓰기 이벤트입니다.');
    error.status = 400;
    error.code = 'INVALID_WRITING_EVENT';
    throw error;
  }

  const context = buildWritingEventContext(eventKey, promptKey);
  if (!context) {
    const error = new Error('유효하지 않은 글쓰기 이벤트 주제입니다.');
    error.status = 400;
    error.code = 'INVALID_WRITING_EVENT_PROMPT';
    throw error;
  }

  return context;
}

async function saveWritingEventContextForPost(postId, userId, context) {
  if (!postId || !userId || !context) return null;

  await dbRunAsync(
    `
      INSERT INTO post_writing_event_contexts (
        post_id,
        user_id,
        event_key,
        event_title,
        prompt_key,
        prompt_day,
        prompt_title,
        prompt_body,
        source
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(post_id) DO UPDATE SET
        event_key = excluded.event_key,
        event_title = excluded.event_title,
        prompt_key = excluded.prompt_key,
        prompt_day = excluded.prompt_day,
        prompt_title = excluded.prompt_title,
        prompt_body = excluded.prompt_body,
        source = excluded.source,
        updated_at = CURRENT_TIMESTAMP
    `,
    [
      postId,
      userId,
      context.eventKey,
      context.eventTitle,
      context.promptKey,
      context.promptDay,
      context.promptTitle,
      context.promptBody,
      context.source,
    ]
  );

  return context;
}

async function logPostActivationEvents(userId, postId) {
  await logUxEvent({
    user_id: userId,
    event_name: 'post_create_success',
    source: 'server_post',
    properties: { post_id: postId },
  });

  const firstPost = await dbGetAsync(
    `
      SELECT id, created_at
      FROM posts
      WHERE user_id = ?
      ORDER BY datetime(created_at) ASC, id ASC
      LIMIT 1
    `,
    [userId]
  );

  if (!firstPost || Number(firstPost.id) !== Number(postId)) {
    return;
  }

  const verifyEvent = await dbGetAsync(
    `
      SELECT created_at
      FROM ux_events
      WHERE user_id = ? AND event_name = 'verify_email_success'
      ORDER BY datetime(created_at) ASC, id ASC
      LIMIT 1
    `,
    [userId]
  );

  if (!verifyEvent?.created_at || !firstPost.created_at) {
    return;
  }

  const diff = await dbGetAsync(
    `SELECT ((julianday(?) - julianday(?)) * 24.0) AS diff_hours`,
    [firstPost.created_at, verifyEvent.created_at]
  );

  const hoursFromVerify = Number(diff?.diff_hours);
  if (!Number.isFinite(hoursFromVerify)) return;
  if (hoursFromVerify < 0 || hoursFromVerify > 24) return;

  await logUxEvent({
    user_id: userId,
    event_name: 'first_post_created_24h',
    source: 'server_post',
    properties: {
      post_id: postId,
      hours_from_verify: Number(hoursFromVerify.toFixed(2)),
    },
  });
}

module.exports = { parseWritingEventContext, saveWritingEventContextForPost, logPostActivationEvents };
