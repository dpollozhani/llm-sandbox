import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createApp } from '../app.js';
import { createGameSource } from '../covers.js';
import { createPush, isPushEndpoint } from '../push.js';

// Needs an empty, disposable database: the tables are dropped first.
const url = process.env.TEST_DATABASE_URL;
let db, app, server, base;
const sent = [];

before(async () => {
  if (!url) return;
  const clean = await openDb(url);
  await clean.query('DROP TABLE IF EXISTS votes, shortlist, hidden_games, subscriptions, vapid, notes, ratings, games, sessions, invites, members');
  await clean.end();
  db = await openDb(url);
  const doom = { url: 'https://www.igdb.com/games/doom', id: 7, name: 'DOOM', year: 1993, platforms: ['PC'], cover_url: 'https://images.igdb.com/d.jpg' };
  const gameSource = { search: async () => [doom], get: async (i) => (i === doom.id ? doom : null),
    links: async () => [doom] };
  const push = { publicKey: 'key', send: async (to, message) => { sent.push([to.endpoint, message.body]); } };
  app = createApp(db, { setupCode: 'secret-code', gameSource, push });
  server = app.listen(0);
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

  const device = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(20) } };
  assert.equal((await admin('POST', '/api/subscription', { ...device, endpoint: 'https://evil.example/x' })).status, 400);
  assert.equal((await admin('POST', '/api/subscription', device)).status, 200);

  await friend('POST', '/api/games', { title: 'Doom', current: true });
  assert.equal((await friend('POST', '/api/games', { title: 'Quake', current: true })).status, 409);
  const first = (await friend('GET', '/api/board')).body.games[0];
  await friend('POST', `/api/games/${first.id}/finish`);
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

  // The admin hears about what the friend did, never about their own note.
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sent.map(([, body]) => body), [
    'pal set the current game: Doom', 'pal finished Doom', 'pal set the current game: Quake', 'pal rated Quake 4/5',
  ]);

  assert.equal((await friend('POST', '/api/hidden', { title: 'x' })).status, 400);
  assert.equal((await friend('POST', '/api/hidden', { igdb_id: 7 })).status, 200);
  assert.deepEqual((await admin('GET', '/api/board')).body.hidden, [{ igdb_id: 7, name: 'DOOM', igdb_url: 'https://www.igdb.com/games/doom' }]);
  await admin('DELETE', '/api/hidden/7');
  assert.deepEqual((await admin('GET', '/api/board')).body.hidden, []);

  // A member's own status keeps their score, and does not finish the game for the club.
  assert.equal((await friend('PUT', `/api/games/${quake.id}/status`, { status: 'done' })).status, 400);
  await friend('PUT', `/api/games/${quake.id}/status`, { status: 'abandoned', remark: ' too hard ' });
  await friend('PUT', `/api/games/${quake.id}/status`, { status: 'abandoned', remark: 'too hard' }); // no news
  await friend('PUT', `/api/games/${quake.id}/status`, { status: 'abandoned', remark: 'way too hard' });
  await friend('PUT', `/api/games/${quake.id}/rating`, { score: 4, hours: 3 });
  const mine = async () => {
    const b = (await friend('GET', '/api/board')).body;
    return [b.ratings.find((r) => r.game_id === quake.id), b.games.find((g) => g.id === quake.id)];
  };
  let [verdict, stillCurrent] = await mine();
  assert.deepEqual([verdict.status, verdict.remark, verdict.score, stillCurrent.is_current], ['abandoned', 'way too hard', 4, true]);
  await friend('PUT', `/api/games/${quake.id}/status`, { status: '', remark: 'ignored' });
  [verdict] = await mine();
  assert.deepEqual([verdict.status, verdict.remark, verdict.score], [null, null, 4]);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sent.map(([, body]) => body).filter((body) => body.includes('abandoned') || body.includes('remark')),
    [`pal abandoned ${stillCurrent.title}: too hard`, `pal's final remark on ${stillCurrent.title}: way too hard`]);

  // Older entries get their link filled in.
  assert.equal(board.games.find((g) => g.id === quake.id).igdb_url, 'https://www.igdb.com/games/doom');
  await db.query('UPDATE games SET igdb_url = NULL');
  await app.locals.backfillLinks();
  assert.equal((await friend('GET', '/api/board')).body.games.find((g) => g.id === quake.id).igdb_url, 'https://www.igdb.com/games/doom');

  // Shortlist: five games at most, one vote each, and playing one resets the vote.
  const add = (who, title) => who('POST', '/api/shortlist', { title });
  assert.equal((await friend('POST', '/api/shortlist', { igdb_id: 7 })).status, 409); // being played
  for (const title of ['A', 'B', 'C', 'D', 'E']) assert.equal((await add(friend, title)).status, 200);
  assert.equal((await add(friend, 'a')).status, 409);
  const full = await add(admin, 'F');
  assert.equal(full.status, 409);
  assert.match(full.body.error, /full/);
  const [a, b] = (await friend('GET', '/api/board')).body.shortlist;
  await friend('PUT', `/api/shortlist/${a.id}/vote`);
  await friend('PUT', `/api/shortlist/${b.id}/vote`);
  await admin('PUT', `/api/shortlist/${b.id}/vote`);
  assert.deepEqual((await friend('GET', '/api/board')).body.votes.map((v) => v.shortlist_id), [b.id, b.id]);
  await friend('PUT', `/api/shortlist/${b.id}/vote`); // the same again
  await friend('DELETE', '/api/vote');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(sent.map(([, body]) => body).filter((body) => body.includes('voted')),
    ['pal voted for A', 'pal voted for B']);
  assert.equal((await friend('GET', '/api/board')).body.votes.length, 1);
  assert.equal((await friend('POST', '/api/games', { title: 'b', current: true })).status, 409);
  await friend('POST', `/api/games/${quake.id}/finish`);
  await friend('POST', '/api/games', { title: 'b', current: true });
  const after = (await friend('GET', '/api/board')).body;
  assert.deepEqual([after.shortlist.length, after.votes.length], [4, 0]);
  assert.deepEqual(sent.filter(([, body]) => body.endsWith('to the shortlist')).map(([, body]) => body),
    ['A', 'B', 'C', 'D', 'E'].map((t) => `pal added ${t} to the shortlist`));
  sent.length = 4;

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
    DROP TABLE votes, shortlist, hidden_games, subscriptions, vapid, notes, ratings, games, sessions, invites, members;
    CREATE TABLE ratings (game_id INT, member_id INT, score INT CHECK (score BETWEEN 1 AND 10), hours NUMERIC);
    INSERT INTO ratings (member_id, score) VALUES (1, 1), (2, 7), (3, 10), (4, NULL);
  `);
  await (await openDb(url)).end();
  await (await openDb(url)).end(); // a restart must not halve them again
  const { rows } = await old.query('SELECT score, score_out_of_10 AS was FROM ratings ORDER BY member_id');
  assert.deepEqual(rows.map((r) => [r.was, r.score]), [[1, 1], [7, 4], [10, 5], [null, null]]);
  await old.query('DROP TABLE votes, shortlist, hidden_games, subscriptions, vapid, notes, ratings, games, sessions, invites, members');
  await old.end();
});

test('push keys survive restarts and only real push services are accepted', { skip: !url && 'set TEST_DATABASE_URL' }, async () => {
  const fresh = await openDb(url);
  const first = await createPush(fresh, 'https://club.example');
  assert.equal((await createPush(fresh, 'https://club.example')).publicKey, first.publicKey);
  await fresh.query('DROP TABLE votes, shortlist, hidden_games, subscriptions, vapid, notes, ratings, games, sessions, invites, members');
  await fresh.end();
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  for (const bad of ['http://web.push.apple.com/x', 'https://push.apple.com.evil.test/x', 'https://localhost/x', 'nonsense']) {
    assert.equal(isPushEndpoint(bad), false, bad);
  }
});
