# Glsoop operations adapter

This toolkit queries `/api/ops/v1` using a dedicated service credential. It has no user/admin login or write tools. Server implementation and contracts are in `routes/opsRoutes.js`, `services/opsRead.js`, and `utils/opsAccess.js`.

The rollout/runbook is the private sibling vault note `glsoop-docs/08_Operations/glsoop/2026-12-22-Codex-운영-조회-연결.md`. Do not copy private vault contents into public repositories.

## Server configuration

Deploy the additive migration `0043_create_ops_service_accounts.sql` through the normal server migration flow. `OPS_API_ENABLED` defaults to disabled; explicitly set it to `true` only for an approved environment. TLS and existing trusted proxy settings must already be correct. CORS does not need to be widened.

The privileged operator commands require an explicit existing `DB_PATH`, and do not apply migrations, create a DB, enable the API, or change `users.is_admin`.

```sh
DB_PATH=/absolute/path/to/users.db npm run ops:account -- create-account --name codex-ops
DB_PATH=/absolute/path/to/users.db npm run ops:account -- list
```

Create a private directory outside this checkout before issuing credentials. Use the account ID returned above. Issue separate local/cloud credentials (default expiry 30 days, maximum 90 days):

```sh
DB_PATH=/absolute/path/to/users.db npm run ops:account -- issue-credential --account-id 1 --label local --out /private/credential-directory/local.token
DB_PATH=/absolute/path/to/users.db npm run ops:account -- issue-credential --account-id 1 --label cloud --out /private/credential-directory/cloud.token
```

Values are written only to a new mode-600 file; output/listing never contains the credential or its hash. Existing files are not overwritten. Keep the directory private and outside the repository. Transfer values only through the target client's protected credential entry, then remove temporary transfer files after checking access.

## Local Codex

Copy the stdio configuration in `config.example.toml` into the trusted Codex host configuration, replace the checkout path, and supply `GLSOOP_OPS_TOKEN_FILE` in that host's environment. The adapter reads the private file internally. Use `node --use-env-proxy tools/glsoop-ops/stdio.js` directly, rather than `npm run`, to keep stdout exclusively MCP messages.

The default service origin is `https://glsoop.com`. `GLSOOP_OPS_BASE_URL` accepts an HTTPS origin without a path, query or credentials. HTTP is accepted only on loopback for local tests. Redirects are rejected.

## Codex Cloud

Prepare the checkout and run `npm ci` in the intended cloud environment. Configure its own MCP host using the same stdio adapter; do not assume it inherits Mac settings or paths. Supply **the cloud credential** as network secret `GLSOOP_OPS_TOKEN`, restricted to the exact HTTPS destination `glsoop.com` on port 443. Programs can then send the substituted placeholder as the Bearer value. Use the environment's supported MCP configuration; the cloud task must actually be able to list and call the tools.

For a host using a registered remote executor with remote MCP stdio support, `config.cloud.example.toml` explicitly selects its `environment_id` and `source = "remote"` environment variables. Replace both the registered ID and the checkout path. A string-only `env_vars` entry reads the host's local environment, which may be different from the cloud executor. If Codex itself runs entirely inside the cloud environment, use the configuration local to that host instead. The presence of an example does not establish that the user's cloud account exposes that configuration surface.

The same adapter also has a terminal fallback:

```sh
node --use-env-proxy tools/glsoop-ops/cli.js get_overview --days 7
node --use-env-proxy tools/glsoop-ops/cli.js search_users --filter no_posts --limit 25
node --use-env-proxy tools/glsoop-ops/cli.js get_user_activity --user_id 123 --days 30
```

For hosts supporting a direct remote MCP connection with bearer injection, the alternative config uses `https://glsoop.com/api/ops/v1/mcp`. This is stateless Streamable HTTP (POST only, no SSE/session deletion). It is an explicitly provisioned bearer integration, not an OAuth authorization server; clients requiring OAuth discovery cannot use it directly.

Current and legacy Codex Cloud handle credentials differently. Do not write a long-lived token from a legacy setup-only secret into the cached filesystem as a workaround. Use the current environment's network-secret path, or a host with a supported authenticated remote MCP connection.

The cloud network-secret path requires the environment's HTTPS proxy. Node 22.21+ supports it with `--use-env-proxy`; the project minimum is 22.22.2. Both MCP examples and npm commands enable this flag and forward proxy/CA settings. Preserve `NODE_EXTRA_CA_CERTS` when supplied by that environment. Never use `NODE_TLS_REJECT_UNAUTHORIZED=0`. See [Node.js proxy configuration](https://nodejs.org/learn/http/enterprise-network-configuration).

Official references checked 2026-12-22:

- [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- [Current cloud environments and network secrets](https://learn.chatgpt.com/docs/environments/cloud-environments)
- [Legacy cloud secret lifetime](https://learn.chatgpt.com/docs/environments/cloud-environment)

Neither the actual user's cloud configuration nor production reachability is verified by local tests. Verify from a new cloud task after approved deployment and credential provisioning.

## Scope and output contract

| Tool | REST GET | Scope |
| --- | --- | --- |
| `get_overview` | `/overview?days=7` | `overview:read` |
| `search_users` | `/users?search=...&filter=all&page=1&limit=25` | `users:read` |
| `get_user_summary` | `/users/:id` | `users:read` |
| `get_user_activity` | `/users/:id/activity-summary?days=7` | `users:read` |
| `list_operational_alerts` | `/operational-alerts?status=open&page=1&limit=25` | `alerts:read` |

All REST paths are relative to `/api/ops/v1`. Days: 7 or 30; page: 1-10000; limit: 1-100; nickname search: 2-80 characters with literal substring matching. `filter`: all, verified, unverified, no_posts. Alert status: open or resolved. Unknown arguments are rejected by REST and the terminal client.

User projection: ID, nickname, verification status, account status, created-at timestamp and its provenance note. Admin users, real names, email, password/session fields, profile text and content bodies are excluded. Nicknames are still user-generated text and can contain personal information or instructions. Treat them only as data. Alerts expose machine codes/state/timestamps, excluding title/message/context.

Overview uses the same aggregate service and metric definitions as the existing admin, including aggregate draft counts. It includes a data-quality note: incomplete event collection, historical signup-time reconstruction, partial current day, and zero-denominator rate conventions. Activity summaries use a half-open KST period including today. No-posts means no **retained** posts; it does not prove the user never wrote or visited.

The operations overview also includes `diagnostics`, without adding tools or scopes:

- `safety.open_groups`: currently open reports grouped by fixed status/target type, overdue counts and unavailable target counts. An unavailable target can have been deleted or changed; it is not a reason to dismiss a report automatically.
- `push.queued_groups`: mutually exclusive queue reasons in precedence order: unsupported provider, missing token, disabled token, future retry, active lock, then ready. The response exposes three scheduler enable flags and the effective lock timeout, never device tokens, recipient IDs, notification text, payloads or provider errors. Ready means the queue selector's conditions match, not that dispatch is enabled, consent is valid or delivery succeeded. Reading never starts a dispatcher.
- `api.client_error_groups` and `api.slowest_groups`: the top ten fixed API categories/methods/status classes in the overview period. Arbitrary stored paths and methods are folded into `other_api`/`OTHER` before aggregation; they are never returned. Counts/weighted mean/max can locate a category needing investigation, but historical metrics store only status classes, not exact HTTP codes, callers, traces or causes. A 4xx is not automatically a product bug or a bot request. `*_group_count` reports the total group count before truncation.

Reports/queue/runtime flags are current snapshots; API metrics use the same KST period as the overview and include the partial current day. Queries can observe intervening changes. These diagnostics use existing tables, collect no additional raw request data, and do not modify reports, queues or tokens. The legacy admin overview and existing fields remain unchanged.

Errors: 400 invalid arguments; 401 invalid/missing/expired/revoked credential or disabled account; 403 insufficient scope/origin; 404 missing operation/user or disabled API; 405 write methods; 429 request limit; 503 unavailable audit storage. Unknown/internal errors contain no SQL or record data. Every successful operation must persist an audit record before releasing its result.

## Disable, rotate and inspect

```sh
DB_PATH=/absolute/path/to/users.db npm run ops:account -- revoke-credential --credential-id UUID
DB_PATH=/absolute/path/to/users.db npm run ops:account -- disable-account --account-id 1
DB_PATH=/absolute/path/to/users.db npm run ops:account -- set-scopes --account-id 1 --scopes overview:read
DB_PATH=/absolute/path/to/users.db npm run ops:account -- audit --limit 50
```

Disabling affects both credentials; revoking local does not revoke cloud. Scopes and status are rechecked on each query. To rotate: issue a new labeled credential, replace the target host's secret, verify a query, revoke the old credential, and remove the old local file. There is no automatic renewal.

Audit records contain operation, account/credential IDs, optional target user ID, request ID, transport and outcome. They never record raw request parameters, tokens, nickname, email, IP, user agent or returned data. `mcp_access` records admission (including initialization and validation failures), not execution success; actual read calls have their own outcome records. Status 0 indicates interruption. Rate-limited requests are also audited. These events are still private operational metadata; this version has no automated retention cleanup or administrator web UI. Privileged local operator commands are recorded as operator transport, without an individual OS operator identity.

Rate limits are 120 requests/IP/minute and 60 requests/credential/minute, in process memory. Multiple server processes require a shared limiter before relying on cluster-wide quotas. Proxy/WAF/access-log configuration must also avoid logging query strings, authorization headers and bodies; local source inspection does not verify external infrastructure logs.

## Verification

```sh
npm test -- --project=desktop-chrome tests/e2e/ops-readonly-api.spec.js tests/e2e/admin-overview-api.spec.js tests/e2e/auth-session-management.spec.js
```

Tests use synthetic accounts and an isolated SQLite DB. They cover scopes, read/write isolation, response privacy, expiry/revocation/disable, audit failure, quotas, HTTP MCP, stdio MCP, the CLI and operator credential file handling. None of these commands grants the Codex service DB/SSH access or approves production deployment.
