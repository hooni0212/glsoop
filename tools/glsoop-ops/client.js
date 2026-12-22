const fs = require('node:fs');
const { validateToolArgs } = require('./definitions');

function readToken(env) {
  if (env.GLSOOP_OPS_TOKEN) return env.GLSOOP_OPS_TOKEN.trim();
  if (!env.GLSOOP_OPS_TOKEN_FILE) throw new Error('Set GLSOOP_OPS_TOKEN or GLSOOP_OPS_TOKEN_FILE.');
  const fd = fs.openSync(env.GLSOOP_OPS_TOKEN_FILE, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 4096) {
      throw new Error('Token file must be a private regular file (mode 600).');
    }
    return fs.readFileSync(fd, 'utf8').trim();
  } finally { fs.closeSync(fd); }
}

function createOpsClient(env = process.env) {
  const origin = new URL(env.GLSOOP_OPS_BASE_URL || 'https://glsoop.com');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) ||
      origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
    throw new Error('Use an HTTPS origin, or HTTP on loopback for local tests.');
  }
  const token = readToken(env);
  if (!token || /[\r\n]/.test(token)) throw new Error('Invalid credential configuration.');
  return async (operation, input) => {
    const { definition, args } = validateToolArgs(operation, input);
    const url = new URL(`/api/ops/v1${definition.path.replace(':user_id', String(args.user_id))}`, origin);
    for (const [key, value] of Object.entries(args)) {
      if (key !== 'user_id' && value !== undefined) url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(20000) });
    } catch { throw new Error('Glsoop connection failed; check endpoint and network access.'); }
    if (!response.ok) {
      const error = new Error(`Glsoop request failed (${response.status}).`);
      error.code = response.status === 401 ? 'OPS_INVALID_CREDENTIAL' : response.status === 403 ? 'OPS_SCOPE_REQUIRED' : 'OPS_REQUEST_FAILED';
      throw error;
    }
    try { return await response.json(); } catch { throw new Error('Glsoop returned an invalid response.'); }
  };
}

module.exports = { createOpsClient };
