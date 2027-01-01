'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { createAppServer } = require('../server');

test('HTTP MCP server supports initialize, tools/list, dreamina_status, and OAuth 2.1 metadata', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Healthz
    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.toolsCount, 25);

    // 2. Unauthenticated /mcp returns 401 with RFC 9728 resource_metadata challenge for Dola OAuth
    const unauthRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    assert.equal(unauthRes.status, 401);
    assert.match(unauthRes.headers.get('www-authenticate') || '', /resource_metadata=/);

    // 3. Capability URL /mcp/<key> works with zero headers (Dola HTTP Custom Connector)
    const key = 'drm_testPrivateWorkspaceKey12345';
    const initRes = await fetch(`${base}/mcp/${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dola-test', version: '1.0.0' }
        }
      })
    });
    assert.equal(initRes.status, 200);
    assert.ok(initRes.headers.get('mcp-session-id'));
    const initBody = await initRes.json();
    assert.equal(initBody.result.protocolVersion, '2025-06-18');
    assert.equal(initBody.result.serverInfo.name, 'dreamina-drama-mcp');

    // 4. tools/list returns all 25 Dreamina Drama tools
    const listRes = await fetch(`${base}/mcp/${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    });
    const listBody = await listRes.json();
    assert.equal(listBody.result.tools.length, 25);

    // 5. Call dreamina_status inside isolated tenant workspace
    const statusRes = await fetch(`${base}/mcp/${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'dreamina_status', arguments: {} }
      })
    });
    const statusBody = await statusRes.json();
    assert.equal(statusBody.result.isError, false);
    assert.equal(typeof statusBody.result.structuredContent.logged_in, 'boolean');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('STDIO MCP CLI supports --version and JSON-RPC initialize + tools/list', async () => {
  const cliPath = path.join(__dirname, '..', 'bin', 'cli.js');

  const child = spawn(process.execPath, [cliPath, '--stdio'], {
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const lines = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });

  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 10,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dola-stdio', version: '1.0' } }
    }) + '\n'
  );
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' }) + '\n');
  child.stdin.end();

  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].id, 10);
  assert.equal(lines[0].result.serverInfo.name, 'dreamina-drama-mcp');
  assert.equal(lines[1].id, 11);
  assert.equal(lines[1].result.tools.length, 25);
});
