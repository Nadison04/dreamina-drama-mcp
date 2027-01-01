'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');
const { TOOLS, VERSION, findInstalledBinary } = require('./src/dreamina');
const { handleRpcPayload } = require('./src/mcp-core');

// In-memory state for active MCP sessions, SSE streams, and OAuth 2.1 PKCE handshakes
const mcpSessions = new Map();
const sseStreams = new Map();
const oauthClients = new Map();
const oauthCodes = new Map();

function randomToken(prefix = '') {
  return `${prefix}${crypto.randomBytes(24).toString('base64url')}`;
}

function getBaseOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8080').split(',')[0].trim();
  return `${proto}://${host}`;
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-Id'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
}

function readBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function extractSessionKey(req, urlObj, pathKey) {
  if (pathKey && /^[A-Za-z0-9_-]{12,128}$/.test(pathKey)) {
    return pathKey;
  }
  const auth = req.headers.authorization || '';
  const m = auth.match(/^Bearer\s+([A-Za-z0-9._~+/-]{12,256})$/i);
  if (m) {
    return m[1];
  }
  const qKey = urlObj.searchParams.get('key') || urlObj.searchParams.get('token');
  if (qKey && /^[A-Za-z0-9_-]{12,128}$/.test(qKey)) {
    return qKey;
  }
  return null;
}

function sendUnauthorizedOAuthChallenge(req, res) {
  const origin = getBaseOrigin(req);
  res.writeHead(401, {
    'Content-Type': 'application/json; charset=utf-8',
    'WWW-Authenticate': `Bearer realm="dreamina-drama-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
  });
  res.end(
    JSON.stringify({
      error: 'unauthorized',
      error_description:
        'Provide a Connector Key via /mcp/<YOUR_KEY>, Authorization: Bearer <YOUR_KEY>, or click Authorize in Dola to complete OAuth 2.1 PKCE.'
    })
  );
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOAuthConsentHtml(params) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Dreamina Drama MCP Connector</title>
  <style>
    :root { --bg: #faf9f6; --surface: #ffffff; --border: #e5e2dc; --ink: #171614; --muted: #5c5852; --accent: #c2410c; --accent-hover: #9a3412; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--ink); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
    .card { width: 100%; max-width: 460px; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 32px; box-shadow: 0 8px 24px rgba(23, 22, 20, 0.05); }
    .eyebrow { font-size: 12px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--accent); margin-bottom: 8px; }
    h1 { font-size: 22px; line-height: 1.25; margin: 0 0 8px; }
    p { margin: 0 0 20px; color: var(--muted); }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 8px; }
    input[type="text"] { width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; font: 14px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; margin-bottom: 8px; }
    .hint { font-size: 12px; color: var(--muted); margin-bottom: 24px; }
    .actions { display: flex; gap: 12px; }
    button { flex: 1; padding: 12px 16px; border: none; border-radius: 8px; background: var(--accent); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    button:hover { background: var(--accent-hover); }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/oauth/authorize">
    <div class="eyebrow">MCP OAuth 2.1 Connection</div>
    <h1>Connect Dreamina Drama Studio</h1>
    <p>Grant <strong>${escapeHtml(params.clientName || 'Dola MCP Client')}</strong> access to an isolated Dreamina Short-Drama workspace.</p>
    <input type="hidden" name="client_id" value="${escapeHtml(params.client_id)}" />
    <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirect_uri)}" />
    <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
    <input type="hidden" name="code_challenge" value="${escapeHtml(params.code_challenge)}" />
    <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.code_challenge_method)}" />
    <label for="workspace_key">Optional Existing Workspace Key</label>
    <input id="workspace_key" name="workspace_key" type="text" placeholder="Leave blank to mint a dedicated private workspace" autocomplete="off" />
    <div class="hint">If you generated a private key (<code>drm_...</code>) earlier, paste it to share the same Dreamina login across connectors.</div>
    <div class="actions">
      <button type="submit">Approve &amp; Connect</button>
    </div>
  </form>
</body>
</html>`;
}

function createAppServer() {
  const indexHtmlPath = path.join(__dirname, 'public', 'index.html');

  return http.createServer(async (req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const origin = getBaseOrigin(req);
    const urlObj = new URL(req.url || '/', origin);
    const pathname = urlObj.pathname;

    try {
      if (pathname === '/favicon.ico' && req.method === 'GET') {
        res.writeHead(204);
        res.end();
        return;
      }

      // 1. Health & live metadata
      if (pathname === '/healthz' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          name: 'dreamina-drama-mcp',
          version: VERSION,
          toolsCount: TOOLS.length,
          cliInstalled: Boolean(findInstalledBinary())
        });
        return;
      }

      if (pathname === '/api/catalog' && req.method === 'GET') {
        sendJson(res, 200, {
          name: 'dreamina-drama-mcp',
          version: VERSION,
          origin,
          tools: TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            required: t.inputSchema.required || []
          }))
        });
        return;
      }

      // 2. OAuth 2.1 + RFC 9728 Protected Resource + RFC 8414 Auth Server + RFC 7591 Dynamic Client Registration (for Dola HTTP Authorize button)
      if (pathname === '/.well-known/oauth-protected-resource' && req.method === 'GET') {
        sendJson(res, 200, {
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
          bearer_methods_supported: ['header'],
          scopes_supported: ['dreamina:drama']
        });
        return;
      }

      if (
        (pathname === '/.well-known/oauth-authorization-server' ||
          pathname === '/.well-known/openid-configuration') &&
        req.method === 'GET'
      ) {
        sendJson(res, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
          code_challenge_methods_supported: ['S256', 'plain'],
          scopes_supported: ['dreamina:drama']
        });
        return;
      }

      if (pathname === '/oauth/register' && req.method === 'POST') {
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        const clientId = randomToken('dola_client_');
        const record = {
          client_id: clientId,
          client_name: body.client_name || 'Dola Custom Connector',
          redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
          grant_types: body.grant_types || ['authorization_code', 'refresh_token'],
          response_types: body.response_types || ['code'],
          token_endpoint_auth_method: body.token_endpoint_auth_method || 'none',
          client_id_issued_at: Math.floor(Date.now() / 1000)
        };
        oauthClients.set(clientId, record);
        sendJson(res, 201, record);
        return;
      }

      if (pathname === '/oauth/authorize' && req.method === 'GET') {
        const clientId = urlObj.searchParams.get('client_id') || '';
        const redirectUri = urlObj.searchParams.get('redirect_uri') || '';
        if (!redirectUri) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing redirect_uri' });
          return;
        }
        const clientInfo = oauthClients.get(clientId);
        const html = renderOAuthConsentHtml({
          client_id: clientId,
          clientName: clientInfo ? clientInfo.client_name : 'Dola MCP Client',
          redirect_uri: redirectUri,
          state: urlObj.searchParams.get('state') || '',
          code_challenge: urlObj.searchParams.get('code_challenge') || '',
          code_challenge_method: urlObj.searchParams.get('code_challenge_method') || 'S256'
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (pathname === '/oauth/authorize' && req.method === 'POST') {
        const raw = await readBody(req);
        const form = new URLSearchParams(raw);
        const redirectUri = form.get('redirect_uri') || '';
        if (!redirectUri) {
          sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing redirect_uri' });
          return;
        }
        const customKey = (form.get('workspace_key') || '').trim();
        const sessionToken =
          customKey && /^[A-Za-z0-9_-]{12,128}$/.test(customKey) ? customKey : randomToken('drm_');
        const code = randomToken('code_');
        oauthCodes.set(code, {
          clientId: form.get('client_id') || '',
          redirectUri,
          codeChallenge: form.get('code_challenge') || '',
          codeChallengeMethod: form.get('code_challenge_method') || 'S256',
          sessionToken,
          expiresAt: Date.now() + 5 * 60 * 1000
        });
        const target = new URL(redirectUri);
        target.searchParams.set('code', code);
        const state = form.get('state');
        if (state) target.searchParams.set('state', state);
        res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (pathname === '/oauth/token' && req.method === 'POST') {
        const raw = await readBody(req);
        const contentType = req.headers['content-type'] || '';
        const params = contentType.includes('application/json')
          ? new URLSearchParams(JSON.parse(raw || '{}'))
          : new URLSearchParams(raw);
        const grantType = params.get('grant_type');

        if (grantType === 'refresh_token') {
          const refreshToken = params.get('refresh_token') || '';
          if (!refreshToken || refreshToken.length < 12) {
            sendJson(res, 400, { error: 'invalid_grant' });
            return;
          }
          sendJson(res, 200, {
            access_token: refreshToken,
            token_type: 'Bearer',
            expires_in: 2592000,
            refresh_token: refreshToken,
            scope: 'dreamina:drama'
          });
          return;
        }

        const code = params.get('code') || '';
        const codeRecord = oauthCodes.get(code);
        oauthCodes.delete(code);

        if (!codeRecord || codeRecord.expiresAt < Date.now()) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Authorization code expired or invalid' });
          return;
        }

        if (codeRecord.codeChallenge) {
          const verifier = params.get('code_verifier') || '';
          const computed =
            codeRecord.codeChallengeMethod === 'plain'
              ? verifier
              : crypto.createHash('sha256').update(verifier).digest('base64url');
          if (computed !== codeRecord.codeChallenge) {
            sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
            return;
          }
        }

        sendJson(res, 200, {
          access_token: codeRecord.sessionToken,
          token_type: 'Bearer',
          expires_in: 2592000,
          refresh_token: codeRecord.sessionToken,
          scope: 'dreamina:drama'
        });
        return;
      }

      // 3. Streamable HTTP MCP endpoint: /mcp or /mcp/<key>
      const mcpMatch = pathname.match(/^\/mcp(?:\/([A-Za-z0-9_-]+))?\/?$/);
      if (mcpMatch) {
        const sessionKey = extractSessionKey(req, urlObj, mcpMatch[1]);
        if (!sessionKey) {
          sendUnauthorizedOAuthChallenge(req, res);
          return;
        }

        if (req.method === 'POST') {
          const raw = await readBody(req);
          let payload;
          try {
            payload = JSON.parse(raw);
          } catch {
            sendJson(res, 400, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' }
            });
            return;
          }

          let mcpSessionId = req.headers['mcp-session-id'];
          const isInit =
            !Array.isArray(payload) && payload && typeof payload === 'object' && payload.method === 'initialize';
          if (isInit || !mcpSessionId) {
            mcpSessionId = mcpSessionId || randomToken('mcp_');
            mcpSessions.set(mcpSessionId, { sessionKey, createdAt: Date.now() });
          }

          const rpcResponse = await handleRpcPayload(payload, {
            mode: 'http',
            sessionKey
          });

          if (rpcResponse === null) {
            res.writeHead(202, { 'Mcp-Session-Id': mcpSessionId });
            res.end();
            return;
          }

          const accept = req.headers.accept || '';
          const prefersOnlySse = accept.includes('text/event-stream') && !accept.includes('application/json');
          if (prefersOnlySse) {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive',
              'Mcp-Session-Id': mcpSessionId
            });
            res.write(`event: message\ndata: ${JSON.stringify(rpcResponse)}\n\n`);
            res.end();
            return;
          }

          sendJson(res, 200, rpcResponse, { 'Mcp-Session-Id': mcpSessionId });
          return;
        }

        if (req.method === 'GET') {
          const accept = req.headers.accept || '';
          if (!accept.includes('text/event-stream')) {
            sendJson(res, 200, {
              ok: true,
              transport: 'streamable-http',
              endpoint: pathname,
              server: 'dreamina-drama-mcp',
              version: VERSION
            });
            return;
          }
          const mcpSessionId = req.headers['mcp-session-id'] || randomToken('mcp_');
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'Mcp-Session-Id': mcpSessionId
          });
          res.write(': connected\n\n');
          const heartbeat = setInterval(() => {
            res.write(': ping\n\n');
          }, 25000);
          req.on('close', () => clearInterval(heartbeat));
          return;
        }

        if (req.method === 'DELETE') {
          const mcpSessionId = req.headers['mcp-session-id'];
          if (mcpSessionId) mcpSessions.delete(mcpSessionId);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      // 4. Legacy HTTP+SSE transport fallback: /sse/<key> + /messages
      const sseMatch = pathname.match(/^\/sse(?:\/([A-Za-z0-9_-]+))?\/?$/);
      if (sseMatch && req.method === 'GET') {
        const sessionKey = extractSessionKey(req, urlObj, sseMatch[1]);
        if (!sessionKey) {
          sendUnauthorizedOAuthChallenge(req, res);
          return;
        }
        const streamId = randomToken('sse_');
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        sseStreams.set(streamId, { res, sessionKey });
        res.write(`event: endpoint\ndata: ${origin}/messages?sessionId=${encodeURIComponent(streamId)}\n\n`);
        const heartbeat = setInterval(() => {
          res.write(': ping\n\n');
        }, 25000);
        req.on('close', () => {
          clearInterval(heartbeat);
          sseStreams.delete(streamId);
        });
        return;
      }

      if (pathname === '/messages' && req.method === 'POST') {
        const streamId = urlObj.searchParams.get('sessionId') || '';
        const stream = sseStreams.get(streamId);
        if (!stream) {
          sendJson(res, 404, { error: 'SSE session not found' });
          return;
        }
        const raw = await readBody(req);
        const payload = JSON.parse(raw);
        const rpcResponse = await handleRpcPayload(payload, {
          mode: 'http',
          sessionKey: stream.sessionKey
        });
        if (rpcResponse !== null) {
          stream.res.write(`event: message\ndata: ${JSON.stringify(rpcResponse)}\n\n`);
        }
        res.writeHead(202);
        res.end('Accepted');
        return;
      }

      // 5. Connector Setup UI (GET /)
      if (pathname === '/' && req.method === 'GET') {
        const html = fs.readFileSync(indexHtmlPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });
}

function startHttpServer(customPort) {
  const port = Number(customPort ?? process.env.PORT ?? 8080);
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const server = createAppServer();
  server.listen(port, host, () => {
    const boundPort = server.address().port;
    console.log(`Dreamina Drama MCP server listening at http://localhost:${boundPort}`);
  });
  return server;
}

if (require.main === module) {
  startHttpServer();
}

module.exports = {
  createAppServer,
  startHttpServer
};
