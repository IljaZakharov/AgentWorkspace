import type { Agent, Card, Message, BackgroundDescriptor } from '@/types/domain';

export const mockAgents: Agent[] = [
  { id: 'koa',  name: 'Koa',  letter: 'K', color: 'indigo', state: 'online', speaking: true,  hasAvatar: true,  connector: 'hermes' },
  { id: 'maya', name: 'Maya', letter: 'M', color: 'warm',   state: 'online', speaking: false, hasAvatar: false, connector: 'claude' },
];

export const mockCards: Card[] = [
  { id: 'c1', type: 'note',     position: { x: 80,  y: 60  }, size: { w: 160, h: 90  }, content: 'Sprint goals\n· Voice MVP\n· Avatar pipeline' },
  { id: 'c2', type: 'todo',     position: { x: 260, y: 80  }, size: { w: 170, h: 130 }, items: [{ text: 'Setup repo', done: true }, { text: 'Wire chat', done: false }, { text: 'Avatar widget', done: false }] },
  { id: 'c3', type: 'markdown', position: { x: 80,  y: 200 }, size: { w: 200, h: 110 }, markdown: '## Voice MVP\n*Goal:* ship Friday.\nUse `piper` locally.' },
  { id: 'c4', type: 'link',     position: { x: 460, y: 80  }, size: { w: 220, h: 170 }, url: 'https://anthropic.com', title: 'Claude Code · Build with Claude', description: 'Agentic coding in your terminal.', domain: 'anthropic.com' },
  { id: 'c5', type: 'pdf',      position: { x: 300, y: 260 }, size: { w: 220, h: 100 }, filename: 'Voice-MVP-spec.pdf', pages: 12, sizeBytes: 1_400_000, citations: [{ page: 3, byAgent: 'maya' }, { page: 7, byAgent: 'maya' }] },
  { id: 'c6', type: 'image',    position: { x: 560, y: 280 }, size: { w: 180, h: 130 }, src: '', alt: 'sample' },
  { id: 'c7', type: 'voice-clip', position: { x: 80, y: 340 }, size: { w: 190, h: 90 }, durationMs: 12_000, transcript: "Let's pin this thought…" },
];

export const mockMessages: Message[] = [
  { id: 'm1', authorId: 'koa',  text: 'Working on the avatar pipeline now.', ts: Date.now() - 300_000 },
  { id: 'm2', authorId: 'me',   text: 'Loop @Maya in for copy review.',       ts: Date.now() - 240_000, tags: ['maya'] },
  { id: 'm3', authorId: 'koa',  text: 'Pinged Maya. Drafting…',               ts: Date.now() - 180_000 },
];

export const mockBackgrounds: BackgroundDescriptor[] = [
  { id: 'night',     name: 'Night',     category: 'photos',    css: 'radial-gradient(circle at 30% 30%, #2d3561 0%, #1a1f3a 50%, #0d1224 100%)', scope: 'room' },
  { id: 'mountains', name: 'Mountains', category: 'photos',    css: 'linear-gradient(180deg, #b5d4e8 0%, #88a0b8 40%, #4a5d72 70%, #2d3a4f 100%)', scope: 'room' },
  { id: 'forest',    name: 'Forest',    category: 'photos',    css: 'radial-gradient(circle at 30% 30%, #486e3f 0%, #2d4525 50%, #1a2a16 100%)', scope: 'room' },
  { id: 'studio-w',  name: 'Studio warm', category: 'photos',  css: 'radial-gradient(circle at 50% 30%, #f5e0c8 0%, #e2c198 50%, #b0855a 100%)', scope: 'room' },
  { id: 'paper',     name: 'Paper',     category: 'textures',  css: 'repeating-linear-gradient(45deg, #f0ece6 0, #f0ece6 1px, #faf9f7 1px, #faf9f7 18px), #faf9f7', scope: 'room' },
  { id: 'canvas',    name: 'Canvas',    category: 'textures',  css: 'repeating-linear-gradient(0deg, #ece3d2 0, #ece3d2 1px, #f4ecdb 1px, #f4ecdb 3px)', scope: 'room' },
  { id: 'dawn',      name: 'Dawn',      category: 'gradients', css: 'linear-gradient(135deg, #f3c5b8 0%, #e3a1c3 50%, #a78bcf 100%)', scope: 'room' },
  { id: 'noir',      name: 'Noir',      category: 'gradients', css: 'linear-gradient(135deg, #4a4f5a 0%, #2a2e38 50%, #15171c 100%)', scope: 'room' },
  { id: 'cream',     name: 'Cream',     category: 'solids',    css: '#f5efe5', scope: 'room' },
  { id: 'charcoal',  name: 'Charcoal',  category: 'solids',    css: '#1f2228', scope: 'room' },
];

export const defaultBackground = mockBackgrounds[0];
