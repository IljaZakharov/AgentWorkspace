const WORKSPACE_OBJECT_TYPES = new Set([
  'plain_note',
  'markdown_note',
  'link',
  'image',
  'file',
  'todo',
  'voice_clip',
  'pdf',
  'widget',
  'canvas',
]);

const WORKSPACE_OBJECT_LIFECYCLE_STATES = new Set(['active', 'archived', 'trashed', 'deleted']);

const DEFAULT_SIZES = {
  plain_note: { width: 300, height: 190 },
  markdown_note: { width: 320, height: 220 },
  link: { width: 360, height: 220 },
  image: { width: 340, height: 260 },
  file: { width: 340, height: 170 },
  todo: { width: 300, height: 220 },
  voice_clip: { width: 280, height: 140 },
  pdf: { width: 420, height: 520 },
  widget: { width: 360, height: 260 },
  canvas: { width: 520, height: 360 },
};

function rejectInlineFileContent(input) {
  const content = input?.content || {};
  if (content.dataUrl || content.data_url) {
    throw new Error('inline file payloads are not supported; use presigned R2 upload URLs');
  }
}

function normalizeObjectType(type) {
  const value = String(type || 'plain_note').trim().toLowerCase().replace(/-/g, '_');
  if (value === 'note') return 'plain_note';
  if (value === 'markdown') return 'markdown_note';
  if (value === 'voice-clip') return 'voice_clip';
  if (value === 'document') return 'file';
  if (!WORKSPACE_OBJECT_TYPES.has(value)) throw new Error(`unsupported workspace object type: ${value}`);
  return value;
}

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function truncate(value, max = 220) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// FNV-1a hash folded into a stable 4-digit code. This mirrors the frontend
// cardReference helper without exposing the full object id in human copy text.
function shortReferenceId(id) {
  let hash = 2166136261;
  const value = String(id || '');
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 10000).toString().padStart(4, '0');
}

function cardReference(id) {
  return `#${shortReferenceId(id)}`;
}

function summarizeWorkspaceObject(object = {}) {
  const content = plainObject(object.content);
  if (object.type === 'plain_note' || object.type === 'markdown_note') {
    return truncate(content.text || content.markdown || '', 300) || `${object.type} note`;
  }
  if (object.type === 'link') {
    const title = content.title || content.url || 'Link';
    return truncate(`${title}${content.description ? ` — ${content.description}` : ''}`, 300);
  }
  if (object.type === 'image') {
    return truncate(content.name || content.alt || content.url || content.r2Key || 'Image');
  }
  if (object.type === 'file') {
    return truncate(`${content.name || content.fileName || 'File'}${content.contentType ? ` (${content.contentType})` : ''}`, 300);
  }
  if (object.type === 'todo') {
    const items = Array.isArray(content.items) ? content.items : [];
    const done = items.filter((item) => item && item.done).length;
    const preview = items.slice(0, 4).map((item) => `${item.done ? '[x]' : '[ ]'} ${item.text || ''}`).join('; ');
    return truncate(`${done}/${items.length} done${preview ? `: ${preview}` : ''}`, 300);
  }
  if (object.type === 'voice_clip') {
    return truncate(content.transcript || content.text || content.name || 'Voice clip', 300);
  }
  if (object.type === 'pdf') {
    const pages = content.pages ? `, ${content.pages} page${Number(content.pages) === 1 ? '' : 's'}` : '';
    return truncate(`${content.filename || content.name || 'PDF'}${pages}`, 300);
  }
  if (object.type === 'widget') {
    return truncate(content.title || content.widgetName || JSON.stringify(content).slice(0, 260) || 'Widget', 300);
  }
  if (object.type === 'canvas') {
    return truncate(content.title || content.name || JSON.stringify(content).slice(0, 260) || 'Canvas', 300);
  }
  return truncate(JSON.stringify(content), 300);
}

function firstMeaningfulLine(value, stripMarkdown = false) {
  return (
    String(value || '')
      .split(/\r?\n/)
      .map((line) => (stripMarkdown ? line.replace(/^\s*#+\s*|^\s*[-*]\s+/, '') : line).trim())
      .find(Boolean) || ''
  );
}

function workspaceObjectTitle(object = {}) {
  const content = plainObject(object.content);
  const clip = (value, fallback) => truncate(value, 80) || fallback;
  if (content.title) return clip(content.title, 'Card');
  if (object.type === 'plain_note') return clip(firstMeaningfulLine(content.text), 'Note');
  if (object.type === 'markdown_note') return clip(firstMeaningfulLine(content.markdown || content.text, true), 'Markdown note');
  if (object.type === 'todo') {
    const items = Array.isArray(content.items) ? content.items : [];
    const first = items.find((item) => item && String(item.text || '').trim());
    return first ? clip(first.text, 'Todo list') : 'Todo list';
  }
  if (object.type === 'link') return clip(content.siteName || content.site_name || content.url, 'Link');
  if (object.type === 'image') return clip(content.filename || content.name || content.fileName || content.alt, 'Image');
  if (object.type === 'voice_clip') return clip(content.filename || content.name || content.fileName || content.transcript || content.text, 'Voice clip');
  if (object.type === 'pdf' || object.type === 'file') return clip(content.filename || content.name || content.fileName, object.type === 'pdf' ? 'Document' : 'File');
  if (object.type === 'widget') return clip(content.widgetName || content.widget_name || content.name, 'Widget');
  if (object.type === 'canvas') return clip(content.name, 'Canvas');
  return clip(summarizeWorkspaceObject(object), 'Card');
}

function objectReferenceLabel(object = {}) {
  return `${cardReference(object.id)} ${workspaceObjectTitle(object)}`.trim();
}

function normalizeWorkspaceObjectInput(input = {}) {
  if (input.type === 'message') {
    throw new Error('message objects are not supported; chat belongs in room events');
  }
  rejectInlineFileContent(input);
  const type = normalizeObjectType(input.type);
  const size = DEFAULT_SIZES[type] || DEFAULT_SIZES.plain_note;
  return {
    id: input.id,
    type,
    x: finiteNumber(input.x, 80),
    y: finiteNumber(input.y, 80),
    width: finiteNumber(input.width, size.width),
    height: finiteNumber(input.height, size.height),
    zIndex: finiteNumber(input.zIndex, Date.now()),
    content: plainObject(input.content),
    metadata: plainObject(input.metadata),
  };
}

function normalizeWorkspacePatch(patch = {}) {
  rejectInlineFileContent(patch);
  const next = {};
  if (Object.prototype.hasOwnProperty.call(patch, 'type')) next.type = normalizeObjectType(patch.type);
  if (Object.prototype.hasOwnProperty.call(patch, 'state')) {
    const state = String(patch.state || '').trim().toLowerCase();
    if (WORKSPACE_OBJECT_LIFECYCLE_STATES.has(state)) next.state = state;
  }
  for (const key of ['x', 'y', 'width', 'height', 'zIndex']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      const value = Number(patch[key]);
      if (Number.isFinite(value)) next[key] = value;
    }
  }
  for (const key of ['archivedAt', 'trashedAt', 'deletedAt']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      if (patch[key] === null) {
        next[key] = null;
        continue;
      }
      const value = Number(patch[key]);
      if (Number.isFinite(value)) next[key] = value;
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'content')) next.content = plainObject(patch.content);
  if (Object.prototype.hasOwnProperty.call(patch, 'metadata')) next.metadata = plainObject(patch.metadata);
  return next;
}

module.exports = {
  WORKSPACE_OBJECT_TYPES,
  WORKSPACE_OBJECT_LIFECYCLE_STATES,
  DEFAULT_SIZES,
  normalizeObjectType,
  normalizeWorkspaceObjectInput,
  normalizeWorkspacePatch,
  rejectInlineFileContent,
  summarizeWorkspaceObject,
  shortReferenceId,
  cardReference,
  workspaceObjectTitle,
  objectReferenceLabel,
};
