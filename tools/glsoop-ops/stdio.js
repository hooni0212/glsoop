#!/usr/bin/env node
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { createOpsMcpServer } = require('./mcpServer');
const { createOpsClient } = require('./client');

async function main() {
  const server = createOpsMcpServer(createOpsClient());
  await server.connect(new StdioServerTransport());
}
main().catch(() => { console.error('Glsoop MCP startup failed; check credential and endpoint configuration.'); process.exitCode = 1; });
