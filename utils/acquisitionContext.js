const { run: dbRun } = require('./dbAsync');

const FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
const ID_PATTERN = /^[a-zA-Z0-9_.:-]{1,120}$/;
const SENSITIVE_KEY = /(?:password|passwd|^pw$|email|verification|otp|token|authorization|cookie)/i;

function analyticsPath(value, absolute = false) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, 'https://analytics.invalid');
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return `${absolute && url.origin !== 'https://analytics.invalid' ? url.origin : ''}${url.pathname}`;
  } catch { return null; }
}

function sanitizeAnalyticsProperties(value, depth = 0) {
  if (depth > 4 || value === undefined) return null;
  if (typeof value === 'string') {
    if (/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(value)) return null;
    return value.slice(0, 500);
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 30).map(item => sanitizeAnalyticsProperties(item, depth + 1));
  if (typeof value !== 'object') return null;
  return Object.fromEntries(Object.entries(value).slice(0, 40)
    .filter(([key]) => !SENSITIVE_KEY.test(key))
    .map(([key, item]) => [key, /(?:path|url|referrer)$/i.test(key)
      ? analyticsPath(item) : sanitizeAnalyticsProperties(item, depth + 1)]));
}

function normalizeAcquisitionContext(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { anonymous_id: anonymousId, session_id: sessionId } = input;
  if (typeof anonymousId !== 'string' || !ID_PATTERN.test(anonymousId)
      || typeof sessionId !== 'string' || !ID_PATTERN.test(sessionId)) return null;
  const properties = {};
  // Campaign identifiers are slugs, never arbitrary query strings or PII.
  for (const key of FIELDS) {
    const value = input.properties?.[key];
    if (typeof value === 'string' && ID_PATTERN.test(value)) properties[key] = value;
  }
  return { anonymous_id: anonymousId, session_id: sessionId, properties };
}

function readAcquisitionContext(json) {
  try { return normalizeAcquisitionContext(JSON.parse(json)); } catch { return null; }
}

async function saveUserAcquisitionContext(userId, json) {
  const context = readAcquisitionContext(json);
  if (!context) return null;
  await dbRun(`INSERT OR IGNORE INTO user_acquisition_contexts
    (user_id, anonymous_id, session_id, properties_json) VALUES (?, ?, ?, ?)`,
  [userId, context.anonymous_id, context.session_id, JSON.stringify(context.properties)]);
  return context;
}

module.exports = { analyticsPath, sanitizeAnalyticsProperties, normalizeAcquisitionContext,
  readAcquisitionContext, saveUserAcquisitionContext };
