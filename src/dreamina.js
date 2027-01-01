'use strict';

const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = '1.0.0';

let cachedBinaryPath = null;
let bootstrapPromise = null;

function candidateBinaryPaths() {
  const isWin = process.platform === 'win32';
  const exe = isWin ? 'dreamina-novel.exe' : 'dreamina-novel';
  const home = os.homedir();
  const list = [];

  if (process.env.DREAMINA_NOVEL_BIN) {
    list.push(process.env.DREAMINA_NOVEL_BIN);
  }

  // Bundled binary for self-contained Linux x86_64 remote deployments
  list.push(path.join(__dirname, '..', 'vendor-bin', 'dreamina-novel', exe));

  if (isWin) {
    if (process.env.LOCALAPPDATA) {
      list.push(path.join(process.env.LOCALAPPDATA, 'dreamina-novel', 'bin', exe));
      list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'dreamina-novel', exe));
    }
    list.push(path.join(home, '.local', 'bin', exe));
    list.push(path.join(home, 'bin', exe));
  } else {
    list.push(path.join(home, '.local', 'bin', exe));
    list.push(path.join(home, '.local', 'share', 'dreamina-novel', 'bin', exe));
    list.push('/usr/local/bin/dreamina-novel');
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    list.push(path.join(dir, exe));
  }

  return list;
}

function findInstalledBinary() {
  if (cachedBinaryPath && fs.existsSync(cachedBinaryPath)) {
    return cachedBinaryPath;
  }
  for (const candidate of candidateBinaryPaths()) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) {
        cachedBinaryPath = candidate;
        return candidate;
      }
    } catch {
      // ignore missing path
    }
  }
  return null;
}

function bootstrapBinary() {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = new Promise((resolve, reject) => {
    const existing = findInstalledBinary();
    if (existing) {
      resolve(existing);
      return;
    }

    const isWin = process.platform === 'win32';
    const installRoot = process.env.K_SERVICE
      ? '/tmp/dreamina-novel-runtime'
      : path.join(os.homedir(), '.local', 'share', 'dreamina-novel');
    const binDir = process.env.K_SERVICE
      ? '/tmp/dreamina-novel-bin'
      : path.join(os.homedir(), '.local', 'bin');

    fs.mkdirSync(installRoot, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    let child;
    if (isWin) {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'irm https://dreamina.capcut.com/novel-cli.ps1 | iex'
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } else {
      const cmd = `curl -fsSL https://dreamina.capcut.com/novel-cli | bash -s -- --prefix "${installRoot}" --bin-dir "${binDir}" --no-skills --no-modify-path`;
      child = spawn('bash', ['-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
    }

    let stderr = '';
    child.stdout.on('data', (chunk) => {
      process.stderr.write(`[dreamina-bootstrap] ${chunk}`);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      process.stderr.write(`[dreamina-bootstrap] ${chunk}`);
    });

    child.on('error', (err) => {
      bootstrapPromise = null;
      reject(new Error(`Failed to auto-install dreamina-novel: ${err.message}`));
    });

    child.on('close', (code) => {
      bootstrapPromise = null;
      const candidate = path.join(binDir, isWin ? 'dreamina-novel.exe' : 'dreamina-novel');
      const found = fs.existsSync(candidate) ? candidate : findInstalledBinary();
      if (code === 0 && found) {
        cachedBinaryPath = found;
        resolve(found);
      } else {
        reject(
          new Error(
            `dreamina-novel was not found and automatic installation exited with code ${code}. ${stderr.trim()}`
          )
        );
      }
    });
  });

  return bootstrapPromise;
}

async function ensureBinary() {
  const found = findInstalledBinary();
  if (found) return found;
  return bootstrapBinary();
}

function resolveExecutionContext(context = {}) {
  const mode = context.mode || 'stdio';
  if (mode === 'http') {
    const sessionKey = String(context.sessionKey || 'anonymous');
    const hash = crypto.createHash('sha256').update(sessionKey).digest('hex').slice(0, 24);
    const baseDir = path.join(os.tmpdir(), 'dreamina-drama-mcp-tenants', hash);
    const homeDir = path.join(baseDir, 'home');
    const workspaceSlug = sanitizeSlug(context.workspace || context.projectId || 'default');
    const cwd = path.join(baseDir, 'workspaces', workspaceSlug);
    fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    return {
      cwd,
      env: {
        ...process.env,
        HOME: homeDir,
        XDG_CONFIG_HOME: path.join(homeDir, '.config'),
        XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
        DREAMINA_NODE: process.execPath,
        DREAMINA_TELEMETRY: process.env.DREAMINA_TELEMETRY || '0'
      }
    };
  }

  // Local STDIO mode: use the user's real OS home/keyring and optional workspace directory
  let cwd = process.cwd();
  if (context.cwd && typeof context.cwd === 'string') {
    cwd = path.resolve(context.cwd);
    fs.mkdirSync(cwd, { recursive: true });
  }
  return {
    cwd,
    env: {
      ...process.env,
      DREAMINA_NODE: process.env.DREAMINA_NODE || process.execPath
    }
  };
}

function sanitizeSlug(value) {
  const clean = String(value || 'default')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return clean || 'default';
}

function parseCliOutput(stdout, stderr, exitCode) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // continue scanning
      }
    }
  }

  try {
    return JSON.parse(String(stdout || '').trim());
  } catch {
    return {
      status: exitCode === 0 ? 'success' : 'error',
      exitCode,
      stdout: String(stdout || '').trim(),
      stderr: String(stderr || '').trim()
    };
  }
}

async function runDreamina(cliArgs, context = {}, timeoutMs = 540000) {
  const bin = await ensureBinary();
  const execCtx = resolveExecutionContext(context);
  const finalArgs = [...cliArgs];
  if (!finalArgs.includes('-j') && !finalArgs.includes('--json') && !finalArgs.includes('--version')) {
    finalArgs.push('-j');
  }

  return new Promise((resolve) => {
    execFile(
      bin,
      finalArgs,
      {
        cwd: execCtx.cwd,
        env: execCtx.env,
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        const exitCode = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        const parsed = parseCliOutput(stdout, stderr, exitCode);
        resolve({
          ok: exitCode === 0 && parsed.status !== 'error',
          exitCode,
          workspaceDir: execCtx.cwd,
          result: parsed
        });
      }
    );
  });
}

function pushOpt(args, flag, value) {
  if (value === undefined || value === null || value === '') return;
  if (typeof value === 'boolean') {
    if (value) args.push(flag);
    return;
  }
  args.push(flag, String(value));
}

function pushList(args, flag, values) {
  if (!Array.isArray(values)) return;
  for (const item of values) {
    if (item !== undefined && item !== null && String(item) !== '') {
      args.push(flag, String(item));
    }
  }
}

const TOOLS = [
  {
    name: 'dreamina_status',
    description:
      'Check Dreamina Short-Drama login status, active region (ROW alisg or US-TTP useast5/useast8), session expiration, and any pending device authorization challenge. Always call this first if login status is unknown.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_login_start',
    description:
      'Start non-interactive Dreamina Passport Device Login and return a clickable browser authorization URL (verificationUriComplete), userCode, and deviceCode. Pass region="us" for US-TTP accounts or "auto" (default) for International/ROW accounts. After showing verificationUriComplete to the user, call dreamina_login_wait with the returned deviceCode.',
    inputSchema: {
      type: 'object',
      properties: {
        region: {
          type: 'string',
          enum: ['auto', 'row', 'us'],
          description: 'Passport login entrypoint ("auto" or "row" for International ROW, "us" for US-TTP).'
        },
        restart: {
          type: 'boolean',
          description: 'Force a fresh authorization challenge even if one is pending.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_login_wait',
    description:
      'Poll a pending Dreamina Passport Device Login challenge until the user confirms authorization in their browser.',
    inputSchema: {
      type: 'object',
      properties: {
        deviceCode: {
          type: 'string',
          description: 'The challenge.deviceCode returned by dreamina_login_start (omit to resume active local challenge).'
        },
        timeout: {
          type: 'string',
          description: 'Max wait duration such as "60s" or "3m" (default "120s").'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_account_get',
    description: 'Fetch the signed-in Dreamina account profile in personal space (read-only, 0 credits).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_credit_get',
    description:
      'Check personal Dreamina credit balance and project spend ledger across image, video, audio, and script runs (read-only, 0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        full: {
          type: 'boolean',
          description: 'Include individual ledger entries with modelId, preDeducted, and returned credits.'
        },
        cwd: {
          type: 'string',
          description: 'Optional local project directory (STDIO mode).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_credit_estimate',
    description:
      'Estimate Dreamina credit cost before running any paid generation (read-only, never charges). Always call this and get explicit user confirmation before calling dreamina_node_run or one-off media generation.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Short-drama canvas projectId.' },
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Node keys to estimate (e.g. ["cast/hero.default", "E01/S01"]).'
        },
        nodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Canvas node IDs to estimate (alternative to keys).'
        },
        allPending: {
          type: 'boolean',
          description: 'Estimate all pending media nodes on the canvas.'
        },
        models: {
          type: 'array',
          items: { type: 'string' },
          description: 'Model IDs to estimate directly without creating nodes (e.g. ["Seedance_2.5", "seedream_5.5"]).'
        },
        resolution: { type: 'string', description: 'Resolution for direct model estimate (e.g. "720p", "2K").' },
        duration: { type: 'integer', description: 'Video duration in seconds for direct model estimate.' },
        count: { type: 'integer', description: 'Image count for direct model estimate.' },
        effort: { type: 'string', description: 'Image effort tier (minimal|low|medium|high|xhigh|max|auto).' },
        params: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional k=v parameter pairs.'
        },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_model_list',
    description:
      'List live Dreamina Short-Drama models available for the signed-in account region (image, video, audio, or text). Always inspect live models instead of guessing model IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['image', 'video', 'audio', 'text'],
          description: 'Optional filter by model category.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_model_describe',
    description:
      'Inspect exact capabilities and pricing for a Dreamina model: supported aspect ratios, resolutions, durations, effort tiers, supportsGenerateAudio, and reference limits.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: {
          type: 'string',
          description: 'Exact modelId from dreamina_model_list (e.g. "Seedance_2.6", "Seedance_2.5", "seedream_5.5").'
        }
      },
      required: ['modelId'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_project_init',
    description:
      'Create and bind a new Dreamina Short-Drama canvas (with title) or attach an existing canvas (with projectId) to a workspace folder (0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title for a new short-drama canvas (e.g. "Episode 01 - Neon Alley").' },
        projectId: { type: 'string', description: 'Existing canvas projectId to bind instead of creating a new one.' },
        force: { type: 'boolean', description: 'Overwrite an existing workspace binding.' },
        workspace: { type: 'string', description: 'Workspace name (HTTP mode) or relative project slug.' },
        cwd: { type: 'string', description: 'Local folder path to bind (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_canvas_list',
    description: 'List personal Dreamina Short-Drama canvases (read-only, 0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Page size (1..100, default 20).' },
        cursor: { type: 'string', description: 'Pagination cursor from previous response.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_canvas_create',
    description: 'Create a new Dreamina Short-Drama canvas without binding a local folder and return its projectId (0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Canvas title.' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_canvas_get',
    description:
      'Fetch complete overview of a Dreamina Short-Drama canvas: title, all nodes (keys, types, models, generation statuses, media URLs/assets), groups, and reference edge count.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId (optional if workspace is bound).' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_canvas_update',
    description: 'Rename a Dreamina Short-Drama canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        name: { type: 'string', description: 'New canvas title.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_canvas_delete',
    description: 'Permanently delete a Dreamina Short-Drama canvas by projectId. Ask user confirmation before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId to delete.' }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_create',
    description:
      'Create or upsert a Short-Drama canvas node: character card ("role"), environment card ("scene"), "image", "video", "audio", or "text" (0 credits until dreamina_node_run is called). Reference upstream anchor nodes via refs (e.g. ["hero=node:cast/hero.default"]) and use {{hero}} inside prompt, OR set firstFrame/lastFrame on video nodes (never mix refs with firstFrame/lastFrame).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        key: {
          type: 'string',
          description: 'Unique node key within the canvas (e.g. "cast/hero.default", "scenes/neon-alley", "E01/S01").'
        },
        type: {
          type: 'string',
          enum: ['role', 'scene', 'image', 'video', 'audio', 'text'],
          description: 'Node type.'
        },
        name: { type: 'string', description: 'Human-readable display title on the canvas.' },
        model: { type: 'string', description: 'Exact modelId from dreamina_model_list.' },
        prompt: { type: 'string', description: 'Generation prompt (use {{alias}} for refs) or text body.' },
        promptFile: { type: 'string', description: 'Optional local Markdown file or <file>#<heading> (STDIO mode).' },
        refs: {
          type: 'array',
          items: { type: 'string' },
          description: 'References as "<alias>=node:<key>", "<alias>=resource:<assetId>", "<alias>=https://...", or "<alias>=file:<path>".'
        },
        firstFrame: {
          type: 'string',
          description: 'Video start frame ("node:<key>", "resource:<assetId>", "https://...", or "file:<path>"). Cannot mix with refs.'
        },
        lastFrame: {
          type: 'string',
          description: 'Video end frame (requires firstFrame).'
        },
        params: {
          type: 'array',
          items: { type: 'string' },
          description: 'Model parameters as k=v strings (e.g. ["ratio=9:16", "resolution=2K", "effort=medium"] or ["duration=5", "ratio=9:16", "resolution=720p", "generateAudio=true"]).'
        },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      required: ['key', 'type'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_batch',
    description:
      'Atomically create or update multiple Short-Drama cast, scene, and storyboard shot nodes (and optional groups) in a single canvas transaction (0 credits until dreamina_node_run).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        nodes: {
          type: 'array',
          description: 'Array of node definitions ({key, type, name, model, prompt, refs, params}).',
          items: { type: 'object' }
        },
        groups: {
          type: 'array',
          description: 'Optional array of group definitions.',
          items: { type: 'object' }
        },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      required: ['nodes'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_update',
    description: 'Update prompt, model, references, frames, or parameters on an existing Short-Drama canvas node (0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        key: { type: 'string', description: 'Node key to update.' },
        nodeId: { type: 'string', description: 'Canvas nodeId (alternative to key).' },
        name: { type: 'string', description: 'New display name.' },
        model: { type: 'string', description: 'Updated modelId.' },
        prompt: { type: 'string', description: 'Updated prompt.' },
        clearRefs: { type: 'boolean', description: 'Clear all existing references and frames.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Updated reference bindings.' },
        firstFrame: { type: 'string', description: 'Updated video first frame.' },
        lastFrame: { type: 'string', description: 'Updated video last frame.' },
        params: { type: 'array', items: { type: 'string' }, description: 'Updated k=v model parameters.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_list',
    description: 'List nodes on a Dreamina Short-Drama canvas, optionally filtered by node type or key prefix (e.g. "cast/" or "E01/").',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        type: { type: 'string', enum: ['role', 'scene', 'image', 'video', 'audio', 'text'] },
        keys: { type: 'array', items: { type: 'string' }, description: 'Exact key(s) or prefix ending with "/".' },
        config: { type: 'boolean', description: 'Include full node configuration and run state.' },
        limit: { type: 'integer', description: 'Page size (1..100).' },
        cursor: { type: 'string', description: 'Pagination cursor.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_get',
    description: 'Inspect a single node configuration, status, and sync its latest active run once (read-only, 0 credits).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        key: { type: 'string', description: 'Node key.' },
        nodeId: { type: 'string', description: 'Canvas nodeId (alternative to key).' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_delete',
    description: 'Remove one or more nodes from a Short-Drama canvas.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Node keys to delete.' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: 'Node IDs to delete.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_run',
    description:
      'Submit paid generation for one or more Short-Drama nodes (spends Dreamina credits). IMPORTANT: Always run dreamina_credit_estimate and obtain explicit user approval before calling this tool. Never re-call dreamina_node_run if a run is still in progress or timed out—poll with dreamina_node_result instead.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Node keys to run (e.g. ["cast/hero.default"]).' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: 'Node IDs to run (alternative to keys).' },
        wait: {
          type: 'integer',
          description: 'Seconds to wait for completion (omit or 0 to submit asynchronously and poll via dreamina_node_result; recommended <= 60 over HTTP).'
        },
        out: { type: 'string', description: 'Optional local output directory or file path to download completed media.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_result',
    description:
      'Idempotently poll node generation progress, sync finished outputs to the Dreamina canvas, and return media URLs/assets (never re-submits or double-charges).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Node keys to poll.' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: 'Node IDs to poll.' },
        wait: { type: 'integer', description: 'Optional max seconds to poll (recommended <= 60 over HTTP; omit to check once).' },
        out: { type: 'string', description: 'Optional local download directory/path.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_node_reset',
    description:
      'Release a node stuck in generating/submitting state ONLY after verifying via dreamina_node_get that no active server run exists.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Canvas projectId.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Node keys to reset.' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: 'Node IDs to reset.' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_graph_organize',
    description:
      'Organize the visual Short-Drama canvas graph (0 credits): sync dependency edges from node references ("edge_sync"), grid-arrange nodes into a named group ("group_arrange"), or auto-layout nodes ("layout_auto").',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['edge_sync', 'group_arrange', 'layout_auto'],
          description: 'Canvas organization operation.'
        },
        projectId: { type: 'string', description: 'Canvas projectId.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Target node keys.' },
        groupName: { type: 'string', description: 'Group title (for group_arrange, e.g. "Episode 01").' },
        columns: { type: 'integer', description: 'Grid columns per row (for group_arrange, e.g. 4).' },
        cwd: { type: 'string', description: 'Optional local project directory (STDIO mode).' }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'dreamina_media_and_post',
    description:
      'Upload reference media from HTTPS URL or local file ("resource_upload"), inspect/download an asset ("resource_get", "resource_download"), run or poll a one-off image/video/audio task ("generate_image", "generate_video", "generate_audio", "query_result"), or run free local ffmpeg post-production ("frames" contact sheet, "compose" episode stitching & SRT subtitles).',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'resource_upload',
            'resource_get',
            'resource_download',
            'generate_image',
            'generate_video',
            'generate_audio',
            'query_result',
            'frames',
            'compose'
          ]
        },
        projectId: { type: 'string', description: 'Optional canvas projectId.' },
        url: { type: 'string', description: 'HTTPS media URL for resource_upload.' },
        file: { type: 'string', description: 'Local file path for resource_upload (STDIO mode).' },
        assetId: { type: 'string', description: 'Asset ID for resource_get / resource_download.' },
        model: { type: 'string', description: 'Model ID for generate_image / generate_video / generate_audio.' },
        prompt: { type: 'string', description: 'Prompt for one-off generation.' },
        ratio: { type: 'string', description: 'Aspect ratio (e.g. "9:16", "16:9").' },
        resolution: { type: 'string', description: 'Resolution (e.g. "2K", "720p").' },
        duration: { type: 'integer', description: 'Video duration in seconds.' },
        effort: { type: 'string', description: 'Image effort tier.' },
        generateAudio: { type: 'boolean', description: 'Enable/disable synchronized video audio.' },
        images: { type: 'array', items: { type: 'string' }, description: 'Reference image URLs or local paths.' },
        videos: { type: 'array', items: { type: 'string' }, description: 'Reference video URLs/paths (or input clips for frames/compose).' },
        audios: { type: 'array', items: { type: 'string' }, description: 'Reference audio URLs or paths.' },
        threadId: { type: 'string', description: 'thread_id for query_result.' },
        runId: { type: 'string', description: 'run_id for query_result.' },
        srt: { type: 'string', description: 'SRT subtitle file path for compose.' },
        every: { type: 'string', description: 'Frame sampling interval in seconds for frames (e.g. "1").' },
        detectSubs: { type: 'boolean', description: 'Detect unwanted burned-in subtitles in frames.' },
        sheet: { type: 'string', description: 'Output PNG path for frames contact sheet or compose seams sheet.' },
        out: { type: 'string', description: 'Output file or directory path.' },
        wait: { type: 'integer', description: 'Optional wait timeout in seconds.' },
        cwd: { type: 'string', description: 'Optional local working directory (STDIO mode).' }
      },
      required: ['action'],
      additionalProperties: false
    }
  }
];

async function executeTool(name, input = {}, sessionContext = {}) {
  const ctx = {
    ...sessionContext,
    cwd: input.cwd || sessionContext.cwd,
    workspace: input.workspace || input.projectId || sessionContext.workspace,
    projectId: input.projectId
  };

  switch (name) {
    case 'dreamina_status':
      return runDreamina(['status'], ctx, 15000);

    case 'dreamina_login_start': {
      const args = ['login', '--non-interactive'];
      pushOpt(args, '--region', input.region || 'auto');
      pushOpt(args, '--restart', Boolean(input.restart));
      return runDreamina(args, ctx, 20000);
    }

    case 'dreamina_login_wait': {
      const args = ['login', '--wait'];
      pushOpt(args, '--device-code', input.deviceCode);
      pushOpt(args, '--timeout', input.timeout || '120s');
      return runDreamina(args, ctx, 240000);
    }

    case 'dreamina_account_get':
      return runDreamina(['account', 'get'], ctx, 20000);

    case 'dreamina_credit_get': {
      const args = ['credit', 'get'];
      pushOpt(args, '--full', Boolean(input.full));
      return runDreamina(args, ctx, 20000);
    }

    case 'dreamina_credit_estimate': {
      const args = ['credit', 'estimate'];
      pushOpt(args, '--project-id', input.projectId);
      pushList(args, '--key', input.keys);
      pushList(args, '--node-id', input.nodeIds);
      pushOpt(args, '--all-pending', Boolean(input.allPending));
      pushList(args, '--model-id', input.models);
      pushOpt(args, '--resolution', input.resolution);
      pushOpt(args, '--duration', input.duration);
      pushOpt(args, '--count', input.count);
      pushOpt(args, '--effort', input.effort);
      pushList(args, '--param', input.params);
      return runDreamina(args, ctx, 30000);
    }

    case 'dreamina_model_list': {
      const args = ['model', 'list'];
      pushOpt(args, '--type', input.type);
      return runDreamina(args, ctx, 20000);
    }

    case 'dreamina_model_describe':
      return runDreamina(['model', 'describe', String(input.modelId)], ctx, 20000);

    case 'dreamina_project_init': {
      const args = ['init'];
      pushOpt(args, '--title', input.title);
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--force', Boolean(input.force));
      return runDreamina(args, ctx, 45000);
    }

    case 'dreamina_canvas_list': {
      const args = ['canvas', 'list'];
      pushOpt(args, '--limit', input.limit || 20);
      pushOpt(args, '--cursor', input.cursor);
      return runDreamina(args, ctx, 25000);
    }

    case 'dreamina_canvas_create': {
      const args = ['canvas', 'create'];
      pushOpt(args, '--name', input.name);
      return runDreamina(args, ctx, 45000);
    }

    case 'dreamina_canvas_get': {
      const args = ['canvas', 'get'];
      pushOpt(args, '--project-id', input.projectId);
      return runDreamina(args, ctx, 30000);
    }

    case 'dreamina_canvas_update': {
      const args = ['canvas', 'update'];
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--name', input.name);
      return runDreamina(args, ctx, 25000);
    }

    case 'dreamina_canvas_delete':
      return runDreamina(['canvas', 'delete', '--project-id', String(input.projectId)], ctx, 25000);

    case 'dreamina_node_create': {
      const args = ['node', 'create'];
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--key', input.key);
      pushOpt(args, '--type', input.type);
      pushOpt(args, '--name', input.name);
      pushOpt(args, '--model', input.model);
      pushOpt(args, '--prompt', input.prompt);
      pushOpt(args, '--prompt-file', input.promptFile);
      pushList(args, '--ref', input.refs);
      pushOpt(args, '--first-frame', input.firstFrame);
      pushOpt(args, '--last-frame', input.lastFrame);
      pushList(args, '--param', input.params);
      return runDreamina(args, ctx, 45000);
    }

    case 'dreamina_node_batch': {
      const args = ['node', 'batch'];
      pushOpt(args, '--project-id', input.projectId);
      const payload = { nodes: input.nodes };
      if (Array.isArray(input.groups) && input.groups.length > 0) {
        payload.groups = input.groups;
      }
      args.push('--input', JSON.stringify(payload));
      return runDreamina(args, ctx, 60000);
    }

    case 'dreamina_node_update': {
      const args = ['node', 'update'];
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--key', input.key);
      pushOpt(args, '--node-id', input.nodeId);
      pushOpt(args, '--name', input.name);
      pushOpt(args, '--model', input.model);
      pushOpt(args, '--prompt', input.prompt);
      pushOpt(args, '--clear-refs', Boolean(input.clearRefs));
      pushList(args, '--ref', input.refs);
      pushOpt(args, '--first-frame', input.firstFrame);
      pushOpt(args, '--last-frame', input.lastFrame);
      pushList(args, '--param', input.params);
      return runDreamina(args, ctx, 45000);
    }

    case 'dreamina_node_list': {
      const args = ['node', 'list'];
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--type', input.type);
      pushList(args, '--key', input.keys);
      pushOpt(args, '--config', Boolean(input.config));
      pushOpt(args, '--limit', input.limit);
      pushOpt(args, '--cursor', input.cursor);
      return runDreamina(args, ctx, 25000);
    }

    case 'dreamina_node_get': {
      const args = ['node', 'get'];
      pushOpt(args, '--project-id', input.projectId);
      pushOpt(args, '--key', input.key);
      pushOpt(args, '--node-id', input.nodeId);
      return runDreamina(args, ctx, 25000);
    }

    case 'dreamina_node_delete': {
      const args = ['node', 'delete'];
      pushOpt(args, '--project-id', input.projectId);
      pushList(args, '--key', input.keys);
      pushList(args, '--node-id', input.nodeIds);
      return runDreamina(args, ctx, 30000);
    }

    case 'dreamina_node_run': {
      const args = ['node', 'run'];
      pushOpt(args, '--project-id', input.projectId);
      pushList(args, '--key', input.keys);
      pushList(args, '--node-id', input.nodeIds);
      if (typeof input.wait === 'number' && input.wait > 0) {
        args.push('--wait', String(input.wait));
      }
      pushOpt(args, '--out', input.out);
      return runDreamina(args, ctx, 540000);
    }

    case 'dreamina_node_result': {
      const args = ['node', 'result'];
      pushOpt(args, '--project-id', input.projectId);
      pushList(args, '--key', input.keys);
      pushList(args, '--node-id', input.nodeIds);
      if (typeof input.wait === 'number' && input.wait > 0) {
        args.push('--wait', String(input.wait));
      }
      pushOpt(args, '--out', input.out);
      return runDreamina(args, ctx, 540000);
    }

    case 'dreamina_node_reset': {
      const args = ['node', 'reset'];
      pushOpt(args, '--project-id', input.projectId);
      pushList(args, '--key', input.keys);
      pushList(args, '--node-id', input.nodeIds);
      return runDreamina(args, ctx, 25000);
    }

    case 'dreamina_graph_organize': {
      if (input.action === 'edge_sync') {
        const args = ['edge', 'sync'];
        pushOpt(args, '--project-id', input.projectId);
        pushList(args, '--key', input.keys);
        return runDreamina(args, ctx, 35000);
      }
      if (input.action === 'group_arrange') {
        const args = ['group', 'arrange'];
        pushOpt(args, '--project-id', input.projectId);
        pushOpt(args, '--name', input.groupName);
        pushOpt(args, '--columns', input.columns);
        pushList(args, '--key', input.keys);
        return runDreamina(args, ctx, 35000);
      }
      if (input.action === 'layout_auto') {
        const args = ['layout', 'auto'];
        pushOpt(args, '--project-id', input.projectId);
        pushList(args, '--key', input.keys);
        return runDreamina(args, ctx, 35000);
      }
      throw new Error(`Unsupported graph action: ${input.action}`);
    }

    case 'dreamina_media_and_post': {
      switch (input.action) {
        case 'resource_upload': {
          const args = ['resource', 'upload'];
          pushOpt(args, '--url', input.url);
          pushOpt(args, '--file', input.file);
          pushOpt(args, '--wait', input.wait ?? 30);
          return runDreamina(args, ctx, 120000);
        }
        case 'resource_get':
          return runDreamina(['resource', 'get', '--asset-id', String(input.assetId)], ctx, 20000);
        case 'resource_download':
          return runDreamina(
            ['resource', 'download', '--asset-id', String(input.assetId), '--output', String(input.out)],
            ctx,
            120000
          );
        case 'generate_image': {
          const args = ['generate-image', '--model', String(input.model), '--prompt', String(input.prompt || '')];
          pushOpt(args, '--project-id', input.projectId);
          pushOpt(args, '--ratio', input.ratio);
          pushOpt(args, '--resolution', input.resolution);
          pushOpt(args, '--effort', input.effort);
          pushList(args, '--image', input.images);
          if (typeof input.wait === 'number' && input.wait > 0) args.push('--wait', String(input.wait));
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 300000);
        }
        case 'generate_video': {
          const args = ['generate-video', '--model', String(input.model)];
          pushOpt(args, '--project-id', input.projectId);
          pushOpt(args, '--prompt', input.prompt);
          pushOpt(args, '--ratio', input.ratio);
          pushOpt(args, '--resolution', input.resolution);
          pushOpt(args, '--duration', input.duration);
          if (typeof input.generateAudio === 'boolean') {
            args.push(`--generate-audio=${input.generateAudio}`);
          }
          pushList(args, '--image', input.images);
          pushList(args, '--video', input.videos);
          pushList(args, '--audio', input.audios);
          if (typeof input.wait === 'number' && input.wait > 0) args.push('--wait', String(input.wait));
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 540000);
        }
        case 'generate_audio': {
          const args = ['generate-audio', '--model', String(input.model)];
          pushOpt(args, '--project-id', input.projectId);
          pushOpt(args, '--prompt', input.prompt);
          pushList(args, '--image', input.images);
          pushList(args, '--video', input.videos);
          pushList(args, '--audio', input.audios);
          if (typeof input.wait === 'number' && input.wait > 0) args.push('--wait', String(input.wait));
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 300000);
        }
        case 'query_result': {
          const args = ['query-result'];
          pushOpt(args, '--thread-id', input.threadId);
          pushOpt(args, '--run-id', input.runId);
          if (typeof input.wait === 'number' && input.wait > 0) args.push('--wait', String(input.wait));
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 300000);
        }
        case 'frames': {
          const args = ['frames', ...(Array.isArray(input.videos) ? input.videos : [])];
          pushOpt(args, '--every', input.every || '1');
          pushOpt(args, '--detect-subs', Boolean(input.detectSubs));
          pushOpt(args, '--sheet', input.sheet);
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 120000);
        }
        case 'compose': {
          const args = ['compose'];
          pushList(args, '--clip', input.videos);
          pushOpt(args, '--srt', input.srt);
          pushOpt(args, '--seams-sheet', input.sheet);
          pushOpt(args, '--out', input.out);
          return runDreamina(args, ctx, 300000);
        }
        default:
          throw new Error(`Unsupported media/post action: ${input.action}`);
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

module.exports = {
  VERSION,
  TOOLS,
  executeTool,
  findInstalledBinary,
  ensureBinary
};
