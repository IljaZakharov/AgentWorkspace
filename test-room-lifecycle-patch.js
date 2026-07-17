const assert = require('assert');
const { normalizeRoomPatch } = require('./local-db');

assert.deepStrictEqual(
  normalizeRoomPatch({
    title: 'Renamed room',
    state: 'trashed',
    trashedAt: '2026-06-29T09:30:24.000Z',
    deletedAt: null,
    ignored: 'field',
  }),
  {
    title: 'Renamed room',
    state: 'trashed',
    trashedAt: '2026-06-29T09:30:24.000Z',
    deletedAt: null,
  },
);

assert.deepStrictEqual(
  normalizeRoomPatch({
    state: 'active',
    trashedAt: null,
    deletedAt: null,
  }),
  {
    state: 'active',
    trashedAt: null,
    deletedAt: null,
  },
);

assert.deepStrictEqual(
  normalizeRoomPatch({
    state: 'archived',
    trashedAt: 'not-a-date',
    deletedAt: undefined,
  }),
  {},
);
