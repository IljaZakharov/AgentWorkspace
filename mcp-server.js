#!/usr/bin/env node
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const z = require('zod');

function configFromEnv() {
  const link = process.env.AGENT_WORKSPACE_LINK || process.env.AGENT_LINK || '';
  if (link) {
    const url = new URL(link);
    return {
      baseUrl: url.origin,
      roomId: url.searchParams.get('room'),
      roomKey: url.searchParams.get('key'),
    };
  }
  return {
    baseUrl: process.env.AGENT_WORKSPACE_URL || process.env.WORKSPACE_URL || process.env.BASE_URL || '',
    roomId: process.env.ROOM_ID || '',
    roomKey: process.env.ROOM_KEY || process.env.AGENT_KEY || '',
  };
}

const config = configFromEnv();
if (!config.baseUrl || !config.roomId || !config.roomKey) {
  console.error('Missing Agent Workspace config. Set AGENT_WORKSPACE_LINK, or WORKSPACE_URL + ROOM_ID + ROOM_KEY.');
  process.exit(1);
}

let cursor = 0;
const AGENT_NAME = process.env.AGENT_NAME || process.env.MCP_AGENT_NAME || 'MCP Agent';
const AGENT_INSTANCE_ID = process.env.AGENT_INSTANCE_ID || (() => {
  try {
    const url = new URL(process.env.AGENT_WORKSPACE_LINK || process.env.AGENT_LINK || '');
    return url.searchParams.get('agent') || '';
  } catch (_) {
    return '';
  }
})();
const ACTOR_NAME = AGENT_INSTANCE_ID && !AGENT_NAME.includes(`[${AGENT_INSTANCE_ID}]`)
  ? `${AGENT_NAME} [${AGENT_INSTANCE_ID}]`
  : AGENT_NAME;

function roomPath(path, params = {}) {
  const url = new URL(`/api/rooms/${encodeURIComponent(config.roomId)}${path}`, config.baseUrl);
  url.searchParams.set('key', config.roomKey);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  return url;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || `Agent Workspace HTTP ${response.status}`);
  }
  return data;
}

function textResult(value) {
  return {
    content: [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

const server = new McpServer({
  name: 'agent-workspace-room',
  version: '0.1.0',
});

server.registerTool('workspace_get_state', {
  title: 'Get Workspace State',
  description: 'Fetch the current room state: durable workspace objects, recent chat events, participants, and cursor.',
  inputSchema: {
    eventLimit: z.number().int().min(0).max(200).optional().describe('Recent event count to include.'),
    setCursor: z.boolean().optional().describe('Set the internal change cursor to the returned room cursor. Defaults to true.'),
  },
}, async ({ eventLimit = 80, setCursor = true }) => {
  const data = await api(roomPath('', { limit: eventLimit }));
  if (setCursor && Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
  return textResult(data);
});

server.registerTool('workspace_get_changes', {
  title: 'Get Workspace Changes',
  description: 'Get new chat messages and workspace object changes since a cursor. Use this to monitor the room.',
  inputSchema: {
    since: z.number().int().min(0).optional().describe('Cursor to fetch after. Defaults to the server memory cursor.'),
    limit: z.number().int().min(1).max(250).optional(),
    advanceCursor: z.boolean().optional().describe('Advance internal cursor to the returned cursor. Defaults to true.'),
    includeSnapshot: z.boolean().optional().describe('Include a room snapshot with the changes.'),
  },
}, async ({ since, limit = 100, advanceCursor = true, includeSnapshot = false }) => {
  const data = await api(roomPath('/changes', {
    since: since ?? cursor,
    limit,
    snapshot: includeSnapshot ? '1' : '',
  }));
  if (advanceCursor && Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
  return textResult(data);
});

server.registerTool('workspace_wait_for_changes', {
  title: 'Wait For Workspace Changes',
  description: 'Long-poll the room until new chat messages or workspace changes arrive. Use this as the active MCP monitor loop.',
  inputSchema: {
    since: z.number().int().min(0).optional().describe('Cursor to wait after. Defaults to the server memory cursor.'),
    timeoutMs: z.number().int().min(1000).max(60000).optional().describe('Maximum wait time. Defaults to 25000.'),
    pollMs: z.number().int().min(500).max(5000).optional().describe('Polling interval while waiting. Defaults to 1000.'),
    includeSnapshot: z.boolean().optional().describe('Include a room snapshot when changes arrive. Defaults to true.'),
  },
}, async ({ since, timeoutMs = 25000, pollMs = 1000, includeSnapshot = true }) => {
  const startCursor = since ?? cursor;
  const data = await api(roomPath('/changes/wait', {
    since: startCursor,
    limit: 100,
    timeoutMs,
    pollMs,
    snapshot: includeSnapshot ? '1' : '',
  }));
  if (Number.isFinite(Number(data.cursor))) cursor = Number(data.cursor);
  return textResult(data);
});

server.registerTool('workspace_send_chat', {
  title: 'Send Chat Message',
  description: 'Send a message into the single shared room chat. Do not create message cards on the workspace.',
  inputSchema: {
    text: z.string().min(1),
    role: z.enum(['assistant', 'user']).optional().describe('Usually assistant for agent replies.'),
  },
}, async ({ text, role = 'assistant' }) => {
  const data = await api(roomPath('/messages'), {
    method: 'POST',
    body: JSON.stringify({ text, role, actorName: ACTOR_NAME }),
  });
  return textResult(data);
});

server.registerTool('workspace_add_object', {
  title: 'Add Workspace Object',
  description: 'Add a durable object to the table. Use for notes, markdown notes, todos, links, images, voice clips, PDFs, widgets, or canvas objects. Do not use for chat messages.',
  inputSchema: {
    type: z.enum(['plain_note', 'markdown_note', 'link', 'image', 'file', 'todo', 'voice_clip', 'pdf', 'widget', 'canvas']).describe('Object type.'),
    content: z.record(z.any()).describe('Object content. For notes use { "text": "..." }.'),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    metadata: z.record(z.any()).optional(),
  },
}, async (object) => {
  const data = await api(roomPath('/objects'), {
    method: 'POST',
    body: JSON.stringify({ object, actorName: ACTOR_NAME }),
  });
  return textResult(data);
});

server.registerTool('workspace_update_object', {
  title: 'Update Workspace Object',
  description: 'Patch a durable workspace object by ID.',
  inputSchema: {
    objectId: z.string().min(1),
    patch: z.record(z.any()),
    expectedVersion: z.number().int().positive().optional().describe('Optional optimistic concurrency guard from the latest object.version.'),
  },
}, async ({ objectId, patch, expectedVersion }) => {
  const data = await api(roomPath(`/objects/${encodeURIComponent(objectId)}`), {
    method: 'PATCH',
    body: JSON.stringify({ patch, expectedVersion, actorName: ACTOR_NAME }),
  });
  return textResult(data);
});

server.registerTool('workspace_delete_object', {
  title: 'Delete Workspace Object',
  description: 'Delete a durable workspace object by ID.',
  inputSchema: {
    objectId: z.string().min(1),
  },
}, async ({ objectId }) => {
  const data = await api(roomPath(`/objects/${encodeURIComponent(objectId)}`), {
    method: 'DELETE',
  });
  return textResult(data);
});

server.registerTool('workspace_create_upload_intent', {
  title: 'Create Direct Upload Intent',
  description: 'Create a presigned R2/S3 upload URL. Upload file bytes directly to object storage; never send file bytes through this MCP server or hub.js.',
  inputSchema: {
    fileName: z.string().min(1),
    contentType: z.string().min(1).optional(),
    size: z.number().int().min(0).optional(),
    purpose: z.string().min(1).max(40).optional(),
  },
}, async ({ fileName, contentType = 'application/octet-stream', size = 0, purpose = 'objects' }) => {
  const data = await api(roomPath('/uploads'), {
    method: 'POST',
    body: JSON.stringify({ fileName, contentType, size, purpose }),
  });
  return textResult({
    ...data,
    instruction: 'PUT bytes directly to upload.url with upload.headers, then create/update a workspace object with the returned content metadata.',
  });
});

server.registerTool('workspace_get_object_content_url', {
  title: 'Get Object Content URL',
  description: 'Get a short-lived direct R2/S3 read URL for a workspace object that has blob content.',
  inputSchema: {
    objectId: z.string().min(1),
  },
}, async ({ objectId }) => {
  const data = await api(roomPath(`/objects/${encodeURIComponent(objectId)}/content-url`));
  return textResult(data);
});

server.registerTool('workspace_create_export_intent', {
  title: 'Create Room Export Intent',
  description: 'Create a room snapshot manifest and presigned R2/S3 upload URL. Upload the manifest directly to object storage.',
  inputSchema: {
    fileName: z.string().min(1).optional(),
    eventLimit: z.number().int().min(1).max(500).optional(),
  },
}, async ({ fileName, eventLimit = 200 }) => {
  const data = await api(roomPath('/exports'), {
    method: 'POST',
    body: JSON.stringify({ fileName, eventLimit }),
  });
  return textResult({
    ...data,
    instruction: 'PUT JSON.stringify(manifest) directly to upload.url with upload.headers.',
  });
});

server.registerTool('workspace_send_tts_chunk', {
  title: 'Send Browser TTS Chunk',
  description: 'Send transient text chunks for browser-side Kokoro TTS. Use start, chunk, and done events; do not wait for the full response when text is streaming.',
  inputSchema: {
    event: z.enum(['start', 'chunk', 'done']),
    turnId: z.string().min(1),
    text: z.string().optional(),
    chunkIndex: z.number().int().min(0).optional(),
    chunkCount: z.number().int().min(0).optional(),
    final: z.boolean().optional(),
  },
}, async ({ event, turnId, text, chunkIndex, chunkCount, final }) => {
  const data = await api(roomPath('/tts/chunks'), {
    method: 'POST',
    body: JSON.stringify({ event, turnId, text, chunkIndex, chunkCount, final, actorName: ACTOR_NAME }),
  });
  return textResult(data);
});

server.registerTool('workspace_list_participants', {
  title: 'List Participants',
  description: 'List connected and recently seen users, guests, and agents in the room.',
  inputSchema: {},
}, async () => {
  const data = await api(roomPath('/participants'));
  return textResult(data);
});

async function main() {
  console.error(`Agent Workspace MCP connected to ${config.baseUrl}, room ${config.roomId}`);
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
