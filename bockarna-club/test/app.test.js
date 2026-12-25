import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createApp } from '../app.js';
import { createGameSource } from '../covers.js';

// Needs an empty, disposable database: the tables are dropped first.
const url = process.env.TEST_DATABASE_URL;
let db, server, base;

before(async () => {
  if (!url) return;
  const clean = await openDb(url);
  await clean.query('DROP TABLE IF EXISTS notes, ratings, games, sessions, invites, members');
  await clean.end();
  db = await openDb(url);
  const doom = { id: 7, name: 'DOOM', year: 1993, platforms: ['PC'], cover_url: 'https://images.igdb.com/d.jpg' };
  const gameSource = { search: async () => [doom], get: async (i) => (i === doom.id ? doom : null) };
  server = createApp(db, { setupCode: 'secret-code', gameSource }).listen(0);
  base = `http://localhost:${server.address().port}`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await db?.end();
});

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { cookie, ...(method !== 'GET' && { 'content-type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, body: await res.json() };
  };
}

test('invite-only club flow', { skip: !url && 'set TEST_DATABASE_URL' }, async () => {
  const admin = client();
  const friend = client();
  const stranger = client();
  const pw = 'password123';

  assert.equal((await stranger('GET', '/api/board')).status, 401);
  assert.equal((await admin('POST', '/api/setup', { code: 'nope', username: 'boss', password: pw })).status, 403);
  assert.equal((await admin('POST', '/api/setup', { code: 'secret-code', username: 'boss', password: pw })).status, 200);
  assert.equal((await stranger('POST', '/api/setup', { code: 'secret-code', username: 'x2', password: pw })).status, 403);

  const { token } = (await admin('POST', '/api/invites')).body;
  assert.equal((await friend('POST', '/api/invite/accept', { token, username: 'Boss', password: pw })).status, 409);
  assert.equal((await friend('POST', '/api/invite/accept', { token, username: 'Pal', password: pw })).status, 200);
  assert.equal((await stranger('POST', '/api/invite/accept', { token, username: 'sneak', password: pw })).status, 404);
  assert.equal((await friend('POST', '/api/invites')).status, 403);

  await friend('POST', '/api/games', { title: 'Doom', current: true });
  await friend('POST', '/api/games', { title: 'Quake', current: true });
  let board = (await friend('GET', '/api/board')).body;
  const [quake] = board.games.filter((g) => g.is_current);
  const [doom] = board.games.filter((g) => !g.is_current);
  assert.equal(quake.title, 'Quake');
  assert.ok(doom.ended_on);
  assert.equal((await friend('POST', '/api/games', { title: 'Old', ended_on: '2024-02-31' })).status, 400);

  assert.equal((await friend('PUT', `/api/games/${quake.id}/rating`, { score: 6 })).status, 400);
  await friend('PUT', `/api/games/${quake.id}/rating`, { score: 4, hours: '2.5' });
  await admin('POST', `/api/games/${quake.id}/notes`, { body: 'gg' });
  board = (await friend('GET', '/api/board')).body;
  assert.equal(board.ratings[0].hours, 2.5);
  assert.equal((await friend('DELETE', `/api/notes/${board.notes[0].id}`)).status, 403);

  // Picking a match corrects the entry and keeps its notes.
  assert.equal((await friend('PUT', `/api/games/${quake.id}`, { igdb_id: 999 })).status, 400);
  await friend('PUT', `/api/games/${quake.id}`, { igdb_id: 7, title: 'ignored' });
  board = (await friend('GET', '/api/board')).body;
  const fixed = board.games.find((g) => g.id === quake.id);
  assert.deepEqual([fixed.title, fixed.igdb_id, fixed.cover_url], ['DOOM', 7, 'https://images.igdb.com/d.jpg']);
  assert.equal(board.notes.length, 1);

  const pal = board.members.find((m) => m.username === 'pal');
  const reset = (await admin('POST', `/api/members/${pal.id}/reset`)).body.token;
  assert.equal((await stranger('POST', '/api/invite/accept', { token: reset, password: 'newpassword1' })).status, 200);
  assert.equal((await friend('GET', '/api/board')).status, 401);

  await admin('PUT', `/api/members/${pal.id}`, { active: false });
  assert.equal((await stranger('GET', '/api/board')).status, 401);
  assert.equal((await friend('POST', '/api/login', { username: 'pal', password: 'newpassword1' })).status, 401);
});

test('game source maps results, reuses the token and cannot be broken out of', async () => {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, body: String(options.body) });
    const data = url.includes('twitch')
      ? { access_token: 't', expires_in: 3600 }
      : [{ id: 1, name: 'Doom', first_release_date: 755481600, platforms: [{ abbreviation: 'PC' }], cover: { image_id: 'one' } }];
    return { ok: true, json: async () => data };
  };
  const source = createGameSource({ clientId: 'a', clientSecret: 'b', fetch });
  const [doom] = await source.search('Do"om');
  assert.deepEqual([doom.year, doom.platforms, doom.cover_url.endsWith('/one.jpg')], [1993, ['PC'], true]);
  assert.match(calls.at(-1).body, /^search "Do om";/);
  await source.get(1);
  assert.match(calls.at(-1).body, /^where id = 1;/);
  assert.equal(calls.filter((c) => c.url.includes('twitch')).length, 1);
});

test('old 1-10 ratings are converted once', { skip: !url && 'set TEST_DATABASE_URL' }, async () => {
  const old = await openDb(url);
  await old.query(`
    DROP TABLE notes, ratings, games, sessions, invites, members;
    CREATE TABLE ratings (game_id INT, member_id INT, score INT CHECK (score BETWEEN 1 AND 10), hours NUMERIC);
    INSERT INTO ratings (member_id, score) VALUES (1, 1), (2, 7), (3, 10), (4, NULL);
  `);
  await (await openDb(url)).end();
  await (await openDb(url)).end(); // a restart must not halve them again
  const { rows } = await old.query('SELECT score, score_out_of_10 AS was FROM ratings ORDER BY member_id');
  assert.deepEqual(rows.map((r) => [r.was, r.score]), [[1, 1], [7, 4], [10, 5], [null, null]]);
  await old.query('DROP TABLE notes, ratings, games, sessions, invites, members');
  await old.end();
});
