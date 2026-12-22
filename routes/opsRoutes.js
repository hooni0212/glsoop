const crypto = require('node:crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { authenticateOps, withOpsAudit, OpsError } = require('../utils/opsAccess');
const { executeOpsRead } = require('../services/opsRead');
const { createOpsMcpServer } = require('../tools/glsoop-ops/mcpServer');

const router = express.Router();
const limiter = (max, keyGenerator) => rateLimit({
  windowMs: 60000, max, ...(keyGenerator ? { keyGenerator } : {}),
  standardHeaders: true, legacyHeaders: false,
  handler: async (req, res) => {
    try {
      await withOpsAudit({ identity: req.opsIdentity, operation: 'rate_limited',
        requestId: req.opsRequestId, transport: req.path === '/mcp' ? 'mcp' : 'rest' }, async () => {
        throw new OpsError(429, 'OPS_RATE_LIMITED', '조회 요청이 너무 많습니다.');
      });
    } catch (error) { sendError(res, error); }
  },
});

function sendError(res, error) {
  const known = error instanceof OpsError;
  if (!known) console.error('[ops] request failed'); // Do not log SQL, queries or response data.
  if (!res.headersSent) {
    if (known && error.status === 401) res.set('WWW-Authenticate', 'Bearer realm="glsoop-ops"');
    res.status(known ? error.status : 500).json({ ok: false,
      code: known ? error.code : 'OPS_INTERNAL_ERROR', message: known ? error.message : '운영 조회 중 오류가 발생했습니다.' });
  }
}

router.use((req, res, next) => {
  if (process.env.OPS_API_ENABLED !== 'true') return res.status(404).json({ ok: false, code: 'NOT_FOUND' });
  next();
});
router.use(limiter(120));
router.use(async (req, res, next) => {
  req.opsRequestId = crypto.randomUUID();
  res.set('X-Request-Id', req.opsRequestId);
  try {
    const origin = req.headers.origin;
    const allowed = new Set(['https://glsoop.com', 'https://www.glsoop.com']);
    if (process.env.NODE_ENV !== 'production') {
      allowed.add('http://127.0.0.1:3100'); allowed.add('http://localhost:3000');
    }
    if (origin && !allowed.has(origin)) throw new OpsError(403, 'OPS_ORIGIN_FORBIDDEN', '허용되지 않은 요청 출처입니다.');
    req.opsIdentity = await authenticateOps(req.headers.authorization);
    next();
  } catch (error) {
    try {
      await withOpsAudit({ operation: 'access_denied', requestId: req.opsRequestId,
        transport: req.path === '/mcp' ? 'mcp' : 'rest' }, async () => { throw error; });
    } catch (loggedError) { sendError(res, loggedError); }
  }
});
router.use(limiter(60, (req) => req.opsIdentity.credentialId));
router.use(async (req, res, next) => {
  if (req.method === 'GET' || (req.method === 'POST' && req.path === '/mcp')) return next();
  try {
    await withOpsAudit({ identity: req.opsIdentity, operation: 'method_denied', requestId: req.opsRequestId }, async () => {
      throw new OpsError(405, 'OPS_READ_ONLY', '운영 API는 조회만 지원합니다.');
    });
  } catch (error) { res.set('Allow', req.path === '/mcp' ? 'POST' : 'GET'); sendError(res, error); }
});

function read(operation, allowedArgs, userId = false) {
  return async (req, res) => {
    try {
      const invalid = Object.keys(req.query).some((key) => !allowedArgs.includes(key));
      const args = { ...req.query, ...(userId ? { user_id: req.params.id } : {}) };
      // Validation is performed inside the audited service call.
      if (invalid) args.__invalid = true;
      const result = await executeOpsRead(req.opsIdentity, operation, args, { requestId: req.opsRequestId });
      res.json(result);
    } catch (error) { sendError(res, error); }
  };
}

router.get('/overview', read('get_overview', ['days']));
router.get('/users', read('search_users', ['search', 'filter', 'page', 'limit']));
router.get('/users/:id', read('get_user_summary', [], true));
router.get('/users/:id/activity-summary', read('get_user_activity', ['days'], true));
router.get('/operational-alerts', read('list_operational_alerts', ['status', 'page', 'limit']));

router.post('/mcp', async (req, res) => {
  let server;
  try {
    // Records admission even for invalid RPC messages, initialization and tools/list.
    await withOpsAudit({ identity: req.opsIdentity, operation: 'mcp_access', transport: 'mcp', requestId: req.opsRequestId }, async () => true);
    server = createOpsMcpServer((operation, args) => executeOpsRead(req.opsIdentity, operation, args,
      { requestId: req.opsRequestId, transport: 'mcp' }), req.opsIdentity.scopes);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    if (server) await server.close().catch(() => {});
    sendError(res, error);
  }
});
router.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ ok: false, code: 'OPS_STATELESS_MCP' }));
router.use(async (req, res) => {
  try {
    await withOpsAudit({ identity: req.opsIdentity, operation: 'route_not_found', requestId: req.opsRequestId }, async () => {
      throw new OpsError(404, 'OPS_OPERATION_NOT_FOUND', '지원하지 않는 조회입니다.');
    });
  } catch (error) { sendError(res, error); }
});

module.exports = router;
