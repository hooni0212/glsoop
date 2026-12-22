#!/usr/bin/env node
const { createOpsClient } = require('./client');

async function main() {
  const [operation, ...values] = process.argv.slice(2);
  if (!operation || operation === '--help') {
    console.log('Usage: node tools/glsoop-ops/cli.js <get_overview|search_users|get_user_summary|get_user_activity|list_operational_alerts> [--key value]');
    return;
  }
  const args = {};
  for (let i = 0; i < values.length; i += 2) {
    if (!/^--[a-z_]+$/.test(values[i]) || values[i + 1] === undefined) throw new Error('Invalid arguments.');
    const key = values[i].slice(2);
    if (Object.hasOwn(args, key)) throw new Error('Duplicate argument.');
    args[key] = ['days', 'page', 'limit', 'user_id'].includes(key) ? Number(values[i + 1]) : values[i + 1];
  }
  console.log(JSON.stringify(await createOpsClient()(operation, args), null, 2));
}
main().catch(() => { console.error('Glsoop query failed; check operation, arguments, access and network settings.'); process.exitCode = 1; });
