import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../discover.js';

const game = (id, genre, extra = {}) => ({ id, name: `g${id}`, genres: [{ id: genre, name: `n${genre}` }], platform_ids: [6], rating: 90, ...extra });

test('picks add up weights; wildcards avoid familiar genres and the platform filter applies', async () => {
  const source = {
    related: async () => [
      { id: 1, similar: [10, 11], genres: [{ id: 100 }] },
      { id: 2, similar: [11, 12], genres: [{ id: 100 }] },
      { id: 3, similar: [13], genres: [{ id: 100 }] },
    ],
    byIds: async (ids) => ids.map((id) => game(id, 100, id === 12 ? { platform_ids: [48] } : {})),
    acclaimed: async () => [game(20, 100), game(21, 200), game(22, 200), game(23, 300), game(24, 400, { platform_ids: [48] }), game(1, 500)],
  };
  source.trending = async () => [32, 1, 31, 30];
  source.upcoming = async () => { throw new Error('down'); };
  const club = [{ igdb_id: 1, title: 'A', avg: 5 }, { igdb_id: 2, title: 'B', avg: null }, { igdb_id: 3, title: 'Bad', avg: 2 }];
  const { picks, wildcards } = await discover(source, club, [6], [], () => 0);
  assert.deepEqual(picks.map((g) => [g.id, g.score]), [[11, 3], [10, 2.5]]);
  assert.deepEqual(picks[0].because, ['A', 'B']);
  assert.deepEqual(wildcards.map((g) => g.id), [21, 23]);

  // Trending keeps IGDB's order and skips games the club has; a failing list does not break the page.
  const current = await discover(source, club, [6], [31], () => 0);
  assert.deepEqual(current.trending.map((g) => g.id), [32, 30]);
  assert.equal(current.upcoming, null);

  // Every marked platform is required, not just one of them.
  const both = await discover(source, club, [6, 48], [], () => 0);
  assert.deepEqual([both.picks, both.wildcards, both.trending], [[], [], []]);

  const without = await discover(source, club, [6], [11, 21], () => 0);
  assert.deepEqual(without.picks.map((g) => g.id), [10]);
  assert.deepEqual(without.wildcards.map((g) => g.id), [22, 23]);
});

test('picks walk further only while too few, at most three levels', async () => {
  const similar = { 1: [2], 2: [3], 3: [4], 4: [5] }; // a chain: 1 is the club's game
  const asked = [];
  const source = {
    related: async (ids) => ids.map((id) => ({ id, similar: similar[id] ?? [], genres: [] })),
    byIds: async (ids) => { asked.push(ids); return ids.map((id) => game(id, 1)); },
    acclaimed: async () => [],
    trending: async () => [],
    upcoming: async () => [],
  };
  const club = [{ igdb_id: 1, title: 'A', avg: 5 }];
  const { picks } = await discover(source, club, []);
  assert.deepEqual(picks.map((g) => [g.id, g.because]), [[2, ['A']], [3, ['A']], [4, ['A']]]);

  similar[1] = [10, 11, 12, 13, 14, 15, 16, 17];
  asked.length = 0;
  assert.equal((await discover(source, club, [])).picks.length, 8);
  assert.equal(asked.filter((ids) => ids.length).length, 1); // full after level 1
});
