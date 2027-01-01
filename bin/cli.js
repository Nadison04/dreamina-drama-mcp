#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

const args = process.argv.slice(2);

if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${pkg.name} ${pkg.version}\n`);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    [
      `${pkg.name} v${pkg.version} — Dreamina Short-Drama Studio MCP Connector`,
      '',
      'Usage:',
      '  dreamina-drama-mcp              Start MCP server over STDIO (for Dola Desktop, Claude Desktop, OpenFilm, Cursor)',
      '  dreamina-drama-mcp --stdio      Explicitly start MCP server over STDIO',
      '  dreamina-drama-mcp --http       Start Streamable HTTP + OAuth 2.1 MCP server on $PORT (default 8080)',
      '  dreamina-drama-mcp --version    Print version and exit',
      ''
    ].join('\n')
  );
  process.exit(0);
}

if (args.includes('--http') || (!args.includes('--stdio') && process.env.K_SERVICE)) {
  const { startHttpServer } = require('../server');
  startHttpServer();
} else {
  const { startStdioServer } = require('../src/stdio');
  startStdioServer();
}
