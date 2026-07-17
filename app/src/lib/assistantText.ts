const CUE_LINE_RE = /^\s*(?:avatar[_ -]?cue|avatarCue|motion|emotion|gesture|stage[_ -]?direction)\s*:/i;
const FENCED_CUE_BLOCK_RE = /```\s*(?:avatar[_ -]?cue|motion|gesture|stage[_ -]?direction)[\s\S]*?```/gi;
const FENCED_CUE_CAPTURE_RE = /```\s*(avatar[_ -]?cue|motion|gesture|stage[_ -]?direction)\s*\n?([\s\S]*?)```/gi;
const BRACKETED_CUE_RE = /^\s*(?:\[[^\]\n]{1,120}\]|\([^()\n]{1,120}\)|\*[^*\n]{1,120}\*)\s*$/;
const LEADING_BRACKETED_CUE_RE = /^\s*(\[[^\]\n]{1,120}\]|\([^()\n]{1,120}\)|\*[^*\n]{1,120}\*)\s*/;
const TRAILING_BRACKETED_CUE_RE = /\s*(\[[^\]\n]{1,120}\]|\([^()\n]{1,120}\)|\*[^*\n]{1,120}\*)\s*$/;
const CUE_WORD_RE = /\b(?:avatar|cue|gesture|motion|pose|nods?|smiles?|waves?|thinking|listening|speaking|blink|leans?|turns?|looks?|camera|stage|expression|emotion)\b/i;

function isStandaloneCueLine(line: string) {
  if (CUE_LINE_RE.test(line)) return true;
  if (!BRACKETED_CUE_RE.test(line)) return false;
  return CUE_WORD_RE.test(line);
}

function stripInlineEdgeCues(line: string) {
  let output = line;
  for (let i = 0; i < 4; i += 1) {
    const match = output.match(LEADING_BRACKETED_CUE_RE);
    if (!match || !CUE_WORD_RE.test(match[1])) break;
    output = output.slice(match[0].length);
  }
  for (let i = 0; i < 4; i += 1) {
    const match = output.match(TRAILING_BRACKETED_CUE_RE);
    if (!match || !CUE_WORD_RE.test(match[1])) break;
    output = output.slice(0, match.index).trimEnd();
  }
  return output;
}

export type AvatarCue = {
  kind: string;
  payload: string;
};

function normalizeCueKind(kind: string) {
  return kind.trim().toLowerCase().replace(/[ -]/g, '_');
}

export function extractAvatarCues(text: string): AvatarCue[] {
  const cues: AvatarCue[] = [];
  for (const match of text.matchAll(FENCED_CUE_CAPTURE_RE)) {
    cues.push({ kind: normalizeCueKind(match[1] || 'avatar_cue'), payload: (match[2] || '').trim() });
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(avatar[_ -]?cue|avatarCue|motion|emotion|gesture|stage[_ -]?direction)\s*:\s*(.*)$/i);
    if (match) cues.push({ kind: normalizeCueKind(match[1]), payload: match[2].trim() });
  }
  return cues.filter((cue) => cue.payload);
}

export function sanitizeAssistantVisibleText(text: string) {
  return text
    .replace(FENCED_CUE_BLOCK_RE, '')
    .split(/\r?\n/)
    .filter((line) => !isStandaloneCueLine(line))
    .map(stripInlineEdgeCues)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
