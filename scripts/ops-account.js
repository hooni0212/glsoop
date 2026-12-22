#!/usr/bin/env node
// Privileged operator tool. Never imports a DB or writes a credential until arguments are checked.
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const [command, ...flags] = process.argv.slice(2);
  if (!command || command === '--help') {
    console.log(`Usage (explicit DB_PATH required):
  create-account --name codex-ops [--scopes overview:read,users:read,alerts:read]
  issue-credential --account-id ID --label local|cloud --out /private/path/token [--days 30]
  list
  disable-account --account-id ID
  revoke-credential --credential-id ID
  set-scopes --account-id ID --scopes overview:read,users:read
  audit [--limit 50]
Credential values are written only to a new mode-600 file outside the repository.`);
    return;
  }
  const allowed = {
    'create-account': ['name', 'scopes'], 'issue-credential': ['account-id', 'label', 'out', 'days'],
    list: [], 'disable-account': ['account-id'], 'revoke-credential': ['credential-id'],
    'set-scopes': ['account-id', 'scopes'], audit: ['limit'],
  }[command];
  if (!allowed) throw new Error('Unknown command.');
  const args = {};
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i].replace(/^--/, '');
    if (!flags[i].startsWith('--') || !allowed.includes(key) || flags[i + 1] === undefined || Object.hasOwn(args, key)) {
      throw new Error('Invalid or duplicate option.');
    }
    args[key] = flags[i + 1];
  }
  if (!process.env.DB_PATH || !fs.statSync(process.env.DB_PATH).isFile()) throw new Error('An existing DB_PATH is required.');
  process.env.DB_PATH = fs.realpathSync(process.env.DB_PATH);
  process.env.DB_AUTOINIT = 'false';
  const number = (value, min = 1, max = Number.MAX_SAFE_INTEGER) => {
    if (!/^[1-9]\d*$/.test(value || '') || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
      throw new Error('Invalid numeric option.');
    }
    return Number(value);
  };

  const db = require('../db');
  const { allAsync, getAsync, runAsync } = require('../utils/questService');
  const { OPS_SCOPES, parseScopes, createOpsAccount, issueOpsCredential, listOpsAccounts, withOpsAudit } = require('../utils/opsAccess');
  const audit = (identity, operation, execute) => withOpsAudit({ identity, operation, transport: 'operator' }, execute);
  try {
    if (!await getAsync("SELECT name FROM sqlite_master WHERE type='table' AND name='ops_accounts'")) {
      throw new Error('Apply the server migration before using this command.');
    }
    let result;
    if (command === 'create-account') {
      result = await audit(null, 'operator_create_account', () => createOpsAccount({ name: args.name,
        scopes: args.scopes !== undefined ? parseScopes(args.scopes.split(',')) : OPS_SCOPES }));
    } else if (command === 'list') {
      result = await listOpsAccounts();
    } else if (command === 'issue-credential') {
      const accountId = number(args['account-id']);
      const days = number(args.days || '30', 1, 90);
      if (!args.out || !path.isAbsolute(args.out)) throw new Error('An absolute --out path is required.');
      const output = path.join(fs.realpathSync(path.dirname(args.out)), path.basename(args.out));
      const repo = fs.realpathSync(path.join(__dirname, '..'));
      const relative = path.relative(repo, output);
      if (!relative.startsWith(`..${path.sep}`) && relative !== '..') throw new Error('Credential files must stay outside the repository.');
      // Exclusive creation prevents overwrites and symlink following.
      const fd = fs.openSync(output, 'wx', 0o600);
      let credential;
      try {
        await audit({ accountId }, 'operator_issue_credential', async () => {
          credential = await issueOpsCredential({ accountId, label: args.label, days });
        });
        fs.writeFileSync(fd, `${credential.token}\n`);
        fs.fsyncSync(fd);
        const { token, ...metadata } = credential;
        result = { ...metadata, credential_file_written: true };
      } catch (error) {
        if (credential) await runAsync('UPDATE ops_credentials SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?', [credential.id]);
        fs.unlinkSync(output);
        throw error;
      } finally { fs.closeSync(fd); }
    } else if (command === 'disable-account' || command === 'set-scopes') {
      const accountId = number(args['account-id']);
      if (!await getAsync('SELECT id FROM ops_accounts WHERE id = ?', [accountId])) throw new Error('Account not found.');
      await audit({ accountId }, command === 'disable-account' ? 'operator_disable_account' : 'operator_set_scopes', async () => {
        if (command === 'disable-account') await runAsync('UPDATE ops_accounts SET enabled = 0 WHERE id = ?', [accountId]);
        else {
          if (!args.scopes) throw new Error('Explicit scopes are required.');
          await runAsync('UPDATE ops_accounts SET scopes_json = ? WHERE id = ?', [JSON.stringify(parseScopes(args.scopes.split(','))), accountId]);
        }
      });
      result = { ok: true, account_id: accountId };
    } else if (command === 'revoke-credential') {
      const row = await getAsync('SELECT id, account_id FROM ops_credentials WHERE id = ?', [args['credential-id'] || '']);
      if (!row) throw new Error('Credential not found.');
      await audit({ accountId: row.account_id, credentialId: row.id }, 'operator_revoke_credential',
        () => runAsync('UPDATE ops_credentials SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP) WHERE id = ?', [row.id]));
      result = { ok: true, credential_id: row.id };
    } else if (command === 'audit') {
      result = await allAsync('SELECT * FROM ops_audit_events ORDER BY id DESC LIMIT ?', [number(args.limit || '50', 1, 200)]);
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch(() => {
  console.error('Ops account command failed. Check --help, explicit DB_PATH, migrations, arguments and file permissions.');
  process.exitCode = 1;
});
