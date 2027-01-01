import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discover } from '../discover.js';
import { createGameSource } from '../covers.js';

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
  source.popular = async (type) => (type === 1 ? [32, 1, 31, 30] : []);
  source.popularity = async (type) => source.popular(type);
  source.upcoming = async () => { throw new Error('down'); };
  const club = [{ igdb_id: 1, title: 'A', avg: 5 }, { igdb_id: 2, title: 'B', avg: 3.5 }, { igdb_id: 3, title: 'Bad', avg: 2 }];
  const { picks, wildcards } = await discover(source, club, [6], [], () => 0);
  assert.deepEqual(picks.map((g) => [g.id, g.score]), [[11, 3.5], [10, 2.5]]);
  assert.deepEqual(picks[0].because, ['A', 'B']);
  assert.deepEqual(wildcards.map((g) => g.id), [21, 23, 22]); // 22 is a spare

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
    popular: async () => [],
    popularity: async () => [],
    upcoming: async () => [],
  };
  const club = [{ igdb_id: 1, title: 'A', avg: 5 }];
  const { picks } = await discover(source, club, []);
  assert.deepEqual(picks.map((g) => [g.id, g.because]), [[2, ['A']], [3, ['A']], [4, ['A']]]);

  similar[1] = [10, 11, 12, 13, 14, 15, 16, 17];
  asked.length = 0;
  assert.equal((await discover(source, club, [])).picks.length, 8); // no spares to add here
  assert.equal(asked.filter((ids) => ids.length).length, 1); // full after level 1
});

test('picks are based on three random liked games, never unrated or disliked ones', async () => {
  const source = {
    related: async (ids) => ids.map((id) => ({ id, similar: [], genres: [] })),
    byIds: async () => [],
    acclaimed: async () => [],
    popular: async () => [],
    popularity: async () => [],
    upcoming: async () => [],
  };
  const club = [3.5, 5, null, 2, 4, 4.5].map((avg, i) => ({ igdb_id: i + 1, title: `t${i + 1}`, avg }));
  assert.deepEqual((await discover(source, club, [], [], () => 0)).seeds, ['t1', 't2', 't5']);
  assert.deepEqual((await discover(source, club, [], [], () => 0.99)).seeds, ['t6', 't5', 't2']);
});

test('trending weighs Steam where there is a figure and ranks old games down', async () => {
  const now = Date.UTC(2027, 0, 1);
  const yearsAgo = (n) => Math.floor(now / 1000 - n * 31_557_600);
  const release = { 1: yearsAgo(10), 2: yearsAgo(0.5), 3: yearsAgo(0.5) };
  let top = { 1: [1, 2, 3], 5: [1, 3] };
  let figures = top;
  const source = {
    popular: async (type) => top[type],
    popularity: async (type) => figures[type],
    byIds: async (ids) => ids.map((id) => game(id, 1, { release: release[id] })),
    acclaimed: async () => [],
    upcoming: async () => [],
  };
  const trending = async () => (await discover(source, [], [], [], Math.random, now)).trending.map((g) => g.id);
  // Game 1 tops both but is ten years old; 2 has no Steam figure.
  assert.deepEqual(await trending(), [2, 3, 1]);

  // A Steam figure counts even for a game outside Steam's top list.
  top = { 1: [1, 2, 3], 5: [1] };
  figures = { 1: [1, 2, 3], 5: [1, 2] };
  release[1] = release[2];
  assert.deepEqual(await trending(), [1, 2, 3]);
});

test('soon asks for the next 60 days and drops year-only dates', async () => {
  const now = Date.UTC(2026, 11, 1, 15);
  const at = (...date) => Date.UTC(...date) / 1000;
  const asked = [];
  const source = {
    popular: async () => [],
    acclaimed: async () => [],
    upcoming: async (after, platforms, before) => {
      asked.push([after, before]);
      return [game(1, 1, { release: at(2026, 11, 31) }), game(2, 1, { release: at(2027, 0, 15) })];
    },
  };
  const { upcoming, soon } = await discover(source, [], [], [], Math.random, now);
  assert.deepEqual([upcoming.map((g) => g.id), soon.map((g) => g.id)], [[1, 2], [2]]);
  assert.deepEqual(asked, [[at(2026, 11, 1), undefined], [at(2026, 11, 1), at(2027, 0, 30)]]);
});

test('wildcards keep half-unfamiliar games, give spares and leave seen ones for last', async () => {
  const mixed = (id, ...genres) => game(id, 1, { genres: genres.map((g) => ({ id: g })) });
  const source = {
    related: async () => [{ id: 1, similar: [], genres: [{ id: 100 }] }],
    byIds: async () => [],
    popular: async () => [],
    upcoming: async () => [],
    acclaimed: async () => [mixed(10, 100), mixed(11, 100, 200), mixed(12, 100, 101, 100), mixed(13, 200), mixed(14, 200), mixed(15, 300)],
  };
  const club = [{ igdb_id: 1, title: 'A', avg: null }];
  const ids = async (seen) => (await discover(source, club, [], [], () => 0, Date.now(), seen)).wildcards.map((g) => g.id);
  assert.deepEqual(await ids([]), [11, 15, 13, 14]); // new genres first, then repeats
  assert.deepEqual(await ids([11, 15]), [13, 14, 15, 11]);
});

// Stand-ins for the whole source hide a method missing from the real one, so here only the network is faked.
test('the real game source serves every list', async () => {
  const fetch = async (url) => ({
    ok: true,
    json: async () => (url.includes('twitch') ? { access_token: 't', expires_in: 3600 }
      : url.includes('popularity') ? [{ game_id: 5 }]
        : [{ id: 5, name: 'x', first_release_date: 1_800_000_000, genres: [{ id: 9 }], similar_games: [5] }]),
  });
  const source = createGameSource({ clientId: 'a', clientSecret: 'b', fetch });
  const lists = await discover(source, [{ igdb_id: 1, title: 'A', avg: 5 }], [], [], () => 0, Date.UTC(2026, 11, 1));
  assert.equal((await source.links([5])).length, 1);
  assert.equal((await source.get(5)).id, 5);
  for (const name of ['trending', 'upcoming', 'soon']) assert.equal(lists[name]?.length, 1, name);
});
