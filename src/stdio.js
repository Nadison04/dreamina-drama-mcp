'use strict';

const { handleRpcPayload } = require('./mcp-core');

function startStdioServer() {
  let buffer = Buffer.alloc(0);
  let framingMode = null; // 'lsp' or 'line'
  let inFlight = 0;
  let stdinEnded = false;

  function maybeExit() {
    if (stdinEnded && inFlight === 0) {
      process.exit(0);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drainBuffer();
  });

  process.stdin.on('end', () => {
    stdinEnded = true;
    maybeExit();
  });

  function sendResponse(obj, useLsp) {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (useLsp) {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      const preview = buffer.subarray(0, Math.min(buffer.length, 64)).toString('utf8');
      if (preview.startsWith('Content-Length:')) {
        if (!framingMode) framingMode = 'lsp';
        const sepIdx = buffer.indexOf('\r\n\r\n');
        if (sepIdx === -1) return;
        const headerText = buffer.subarray(0, sepIdx).toString('utf8');
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(sepIdx + 4);
          continue;
        }
        const bodyLen = parseInt(match[1], 10);
        const totalLen = sepIdx + 4 + bodyLen;
        if (buffer.length < totalLen) return;
        const bodyText = buffer.subarray(sepIdx + 4, totalLen).toString('utf8');
        buffer = buffer.subarray(totalLen);
        dispatchText(bodyText, true);
      } else {
        if (!framingMode) framingMode = 'line';
        const nlIdx = buffer.indexOf('\n');
        if (nlIdx === -1) return;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (line) dispatchText(line, false);
      }
    }
  }

  function dispatchText(raw, useLsp) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      sendResponse(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
        useLsp
      );
      return;
    }

    inFlight += 1;
    handleRpcPayload(parsed, { mode: 'stdio' })
      .then((res) => sendResponse(res, useLsp))
      .catch((err) => {
        sendResponse(
          { jsonrpc: '2.0', id: null, error: { code: -32603, message: err.message } },
          useLsp
        );
      })
      .finally(() => {
        inFlight -= 1;
        maybeExit();
      });
  }
}

module.exports = { startStdioServer };
