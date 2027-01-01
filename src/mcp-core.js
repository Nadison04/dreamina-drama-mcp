'use strict';

const { VERSION, TOOLS, executeTool } = require('./dreamina');

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const SERVER_INSTRUCTIONS = [
  'Dreamina Short-Drama Studio MCP Connector (ROW & US-TTP).',
  '1. Check login state first with dreamina_status. If logged_in is false, call dreamina_login_start (use region="us" for US accounts, "auto" for International/ROW), present verificationUriComplete to the user, and call dreamina_login_wait.',
  '2. Never guess model keys, aspect ratios, or durations—inspect live models with dreamina_model_list and dreamina_model_describe.',
  '3. Draft scripts, novel breakdowns, and character/shot prompts directly in chat/Markdown for 0 credits.',
  '4. Always run dreamina_credit_estimate and ask explicit user confirmation before calling dreamina_node_run or paid one-off generation.',
  '5. Never resubmit dreamina_node_run on timeout or running status—poll idempotently with dreamina_node_result.'
].join('\n');

const PROMPTS = [
  {
    name: 'short_drama_episode_workflow',
    description: 'End-to-end Dreamina Short-Drama workflow from script to cast anchors, storyboard nodes, credit quote, and episode assembly.',
    arguments: [
      {
        name: 'concept',
        description: 'Story premise, genre, or script excerpt for the short-drama episode.',
        required: true
      },
      {
        name: 'aspect_ratio',
        description: 'Target aspect ratio such as 9:16 (vertical drama) or 16:9.',
        required: false
      }
    ]
  },
  {
    name: 'extract_cast_and_scenes',
    description: 'Extract consistent character (role) and environment (scene) anchor nodes onto a Dreamina canvas and quote credits before rendering.',
    arguments: [
      {
        name: 'script',
        description: 'Episode script text to extract characters and locations from.',
        required: true
      }
    ]
  }
];

const RESOURCES = [
  {
    uri: 'dreamina://playbook/short-drama-production',
    name: 'Dreamina Short-Drama Production Playbook',
    description: 'Core guardrails, node key conventions (cast/<role>.<look>, scenes/<place>, E01/S01), credit confirmation gates, and idempotent polling rules.',
    mimeType: 'text/markdown'
  }
];

const PLAYBOOK_MARKDOWN = `# Dreamina Short-Drama Production Playbook

1. **Auth Check**: Call \`dreamina_status\`. If signed out, run \`dreamina_login_start\` -> show \`verificationUriComplete\` -> \`dreamina_login_wait\`.
2. **Live Models**: Call \`dreamina_model_list\` and \`dreamina_model_describe\` to verify supported ratios, resolutions, durations, \`effort\`, and \`supportsGenerateAudio\`.
3. **Canvas Setup**: Call \`dreamina_canvas_create\` (or \`dreamina_project_init\`) to get a \`projectId\`.
4. **Anchor Assets First**: Create \`role\` and \`scene\` nodes (\`cast/<role>.default\`, \`scenes/<slug>\`) with \`dreamina_node_create\` or \`dreamina_node_batch\`.
5. **Credit Gate**: Call \`dreamina_credit_estimate\` and show total credits + current balance to the user. Only call \`dreamina_node_run\` after explicit user approval.
6. **Storyboard Shots**: Create \`video\` nodes (\`E01/S01\`, \`E01/S02\`, ...) referencing approved anchors via \`refs: ["hero=node:cast/hero.default"]\` and \`{{hero}}\` in prompt (or \`firstFrame\`/\`lastFrame\`, never mixed with \`refs\`). Call \`dreamina_graph_organize\` (\`edge_sync\` + \`group_arrange\`).
7. **Idempotent Polling**: Submit without long blocking waits (\`wait: 0\` or \`wait: 30\`) and poll via \`dreamina_node_result\`. Never re-run \`dreamina_node_run\` while a node is \`running\`.
`;

function negotiateProtocol(clientVersion) {
  if (clientVersion && SUPPORTED_PROTOCOLS.includes(clientVersion)) {
    return clientVersion;
  }
  return SUPPORTED_PROTOCOLS[0];
}

function jsonRpcSuccess(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

async function handleRpcMessage(msg, sessionContext = {}) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return jsonRpcError(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid JSON-RPC 2.0 request');
  }

  const isNotification = msg.id === undefined;
  const { id, method, params = {} } = msg;

  try {
    if (isNotification) {
      // Notifications (notifications/initialized, notifications/cancelled, etc.) return no response
      return null;
    }

    switch (method) {
      case 'initialize': {
        const protocolVersion = negotiateProtocol(params.protocolVersion);
        return jsonRpcSuccess(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: 'dreamina-drama-mcp',
            version: VERSION
          },
          instructions: SERVER_INSTRUCTIONS
        });
      }

      case 'ping':
        return jsonRpcSuccess(id, {});

      case 'tools/list':
        return jsonRpcSuccess(id, { tools: TOOLS });

      case 'tools/call': {
        const toolName = params.name;
        const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        const toolDef = TOOLS.find((t) => t.name === toolName);
        if (!toolDef) {
          return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
        }
        try {
          const outcome = await executeTool(toolName, toolArgs, sessionContext);
          return jsonRpcSuccess(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(outcome.result, null, 2)
              }
            ],
            structuredContent: outcome.result,
            isError: !outcome.ok
          });
        } catch (toolErr) {
          return jsonRpcSuccess(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ status: 'error', message: toolErr.message }, null, 2)
              }
            ],
            isError: true
          });
        }
      }

      case 'prompts/list':
        return jsonRpcSuccess(id, { prompts: PROMPTS });

      case 'prompts/get': {
        const promptName = params.name;
        const promptArgs = params.arguments || {};
        if (promptName === 'short_drama_episode_workflow') {
          const ratio = promptArgs.aspect_ratio || '9:16';
          return jsonRpcSuccess(id, {
            description: 'End-to-end Dreamina Short-Drama episode workflow',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Produce a Dreamina Short-Drama episode in ${ratio} aspect ratio for this concept:\n\n${promptArgs.concept || ''}\n\nFollow the Dreamina Short-Drama Playbook: verify dreamina_status and live models first, draft Story setup + Episode script in Markdown (0 credits), create a canvas and cast/scene anchor nodes, run dreamina_credit_estimate and wait for my confirmation before any dreamina_node_run call.`
                }
              }
            ]
          });
        }
        if (promptName === 'extract_cast_and_scenes') {
          return jsonRpcSuccess(id, {
            description: 'Extract character and scene anchor nodes and estimate credits',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Extract recurring characters (role nodes) and key locations (scene nodes) from this script onto a Dreamina Short-Drama canvas, then call dreamina_credit_estimate and ask my approval before rendering:\n\n${promptArgs.script || ''}`
                }
              }
            ]
          });
        }
        return jsonRpcError(id, -32602, `Unknown prompt: ${promptName}`);
      }

      case 'resources/list':
        return jsonRpcSuccess(id, { resources: RESOURCES });

      case 'resources/templates/list':
        return jsonRpcSuccess(id, { resourceTemplates: [] });

      case 'resources/read': {
        if (params.uri === 'dreamina://playbook/short-drama-production') {
          return jsonRpcSuccess(id, {
            contents: [
              {
                uri: params.uri,
                mimeType: 'text/markdown',
                text: PLAYBOOK_MARKDOWN
              }
            ]
          });
        }
        return jsonRpcError(id, -32602, `Unknown resource URI: ${params.uri}`);
      }

      default:
        return jsonRpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    return jsonRpcError(id, -32603, err.message || 'Internal MCP server error');
  }
}

async function handleRpcPayload(payload, sessionContext = {}) {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return jsonRpcError(null, -32600, 'Empty JSON-RPC batch');
    }
    const responses = [];
    for (const item of payload) {
      const res = await handleRpcMessage(item, sessionContext);
      if (res !== null) responses.push(res);
    }
    return responses.length > 0 ? responses : null;
  }
  return handleRpcMessage(payload, sessionContext);
}

module.exports = {
  SUPPORTED_PROTOCOLS,
  handleRpcPayload
};
