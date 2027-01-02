import { pullToRefresh } from './pull.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const errorBox = document.getElementById('error');
const drafts = new Map(); // unsaved input, kept across live redraws
const open = new Set();   // expanded log entries and editors
const picks = new Map();  // form -> the search match the member picked
const matches = new Map(); // form -> latest search results
const timers = new Map();
let board, events, inviteLink;
let discovery; // latest recommendations, kept so live redraws do not reshuffle them
let subscription; // this device's push subscription, if notifications are on
// Missing on iOS unless the app was opened from the home screen.
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const worker = pushSupported ? navigator.serviceWorker.register('/sw.js') : null;

// Builds DOM nodes. Strings become text nodes, so member input is never parsed as HTML.
function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

async function api(method, url, body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}

function showError(err) {
  errorBox.textContent = err?.message ?? '';
  errorBox.hidden = !err;
}

// For work the app starts on its own: it must not clear a message the member has yet to read.
async function quietly(fn) {
  try { await fn(); } catch (err) { showError(err); }
}

// For something the member did.
function act(fn) {
  showError();
  return quietly(fn);
}

// A form field. Its value survives redraws until the form is submitted.
function field(key, props, tag = 'input', ...children) {
  const el = h(tag, { name: key.split(':').pop(), ...props }, ...children);
  el.dataset.key = key;
  if (drafts.has(key)) el.value = drafts.get(key);
  el.addEventListener('input', () => drafts.set(key, el.value));
  return el;
}

function form(props, submit, ...children) {
  const el = h('form', props, ...children);
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(el));
    act(async () => {
      await submit(values);
      for (const input of el.querySelectorAll('[data-key]')) drafts.delete(input.dataset.key);
      if (board) await refresh();
    });
  });
  return el;
}

const button = (label, onclick, className = '') => h('button', { type: 'button', textContent: label, className, onclick: () => act(onclick) });
const submitButton = (label) => h('button', { textContent: label });
const name = (memberId) => board.members.find((m) => m.id === memberId)?.username ?? '?';

function average(gameId) {
  const scores = board.ratings.filter((r) => r.game_id === gameId && r.score).map((r) => r.score);
  return scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : '-';
}

function gameDetails(game) {
  const ratings = board.ratings.filter((r) => r.game_id === game.id);
  const mine = ratings.find((r) => r.member_id === board.me.id);
  const score = field(`g${game.id}:score`, {}, 'select',
    h('option', { value: '', textContent: '-' }),
    Array.from({ length: 5 }, (_, i) => h('option', { value: String(i + 1), textContent: String(i + 1) })));
  const hours = field(`g${game.id}:hours`, { type: 'number', min: 0, max: 100000, step: 0.1, size: 6 });
  if (!drafts.has(`g${game.id}:score`)) score.value = mine?.score ?? '';
  if (!drafts.has(`g${game.id}:hours`)) hours.value = mine?.hours ?? '';

  const status = field(`g${game.id}:status`, {}, 'select',
    [['', 'Still playing'], ['completed', 'Completed'], ['abandoned', 'Abandoned']]
      .map(([value, textContent]) => h('option', { value, textContent })));
  const remark = field(`g${game.id}:remark`, { rows: 2, maxLength: 500, placeholder: 'Final remark (optional)', ariaLabel: 'Final remark' }, 'textarea');
  if (!drafts.has(`g${game.id}:status`)) status.value = mine?.status ?? '';
  if (!drafts.has(`g${game.id}:remark`)) remark.value = mine?.remark ?? '';
  const marks = { completed: '✓ completed', abandoned: '✗ abandoned' };

  return [
    h('p', {}, 'Club score: ', h('span', { className: 'score', textContent: `${average(game.id)}/5` })),
    h('p', { className: 'meta' }, ratings.map((r) => `${name(r.member_id)}: ${r.score ?? '-'}/5${r.hours != null ? ` (${r.hours}h)` : ''}${r.status ? ` ${marks[r.status]}` : ''}`).join('  |  ') || 'No ratings yet.'),
    form({}, (v) => api('PUT', `/games/${game.id}/rating`, v),
      h('label', {}, 'My score ', score), h('label', {}, 'Hours ', hours), submitButton('Save')),
    remembered(`remarks${game.id}`, `Final remarks (${ratings.filter((r) => r.remark).length})`,
      h('ul', {}, ratings.filter((r) => r.remark).map((r) => h('li', {},
        h('div', { className: 'meta', textContent: `${name(r.member_id)} · ${marks[r.status]}` }),
        h('p', { textContent: r.remark })))),
      form({ className: 'verdict' }, (v) => api('PUT', `/games/${game.id}/status`, v),
        h('label', {}, 'My status ', status), remark, submitButton('Save status'))),
    remembered(`notes${game.id}`, `Notes (${board.notes.filter((n) => n.game_id === game.id).length})`,
      h('ul', {}, board.notes.filter((n) => n.game_id === game.id).map((n) => h('li', {},
        h('div', { className: 'row meta' }, `${name(n.member_id)} · ${new Date(n.created_at).toLocaleString()}`,
          (n.member_id === board.me.id || board.me.is_admin) && button('Delete', async () => {
            if (!confirm('Delete this note?')) return;
            await api('DELETE', `/notes/${n.id}`);
            await refresh();
          }, 'small')),
        h('p', { textContent: n.body })))),
      form({}, (v) => api('POST', `/games/${game.id}/notes`, v),
        field(`g${game.id}:body`, { rows: 2, maxLength: 2000, required: true, placeholder: 'Tips, hot takes, where you are stuck...', ariaLabel: 'New note' }, 'textarea'),
        submitButton('Post note'))),
  ];
}

const cover = (g) => g.cover_url && h('img', { className: 'cover', src: g.cover_url, alt: '', loading: 'lazy' });
// A game's name, linking to its IGDB page when it has been matched.
const gameName = (title, url, className = '') => (url
  ? h('a', { className, href: url, textContent: title, target: '_blank', rel: 'noopener' })
  : h('span', { className, textContent: title }));
const dates = (g) => [g.started_on, g.ended_on].filter(Boolean).join(' → ');
// The list of search matches under a title field.
function matchList(p) {
  const list = matches.get(p);
  const picked = picks.get(p);
  const el = h('div', { className: 'matches' },
    picked && h('p', { className: 'meta', textContent: `✓ Picked: ${picked.name}${picked.year ? ` (${picked.year})` : ''}` }),
    list && !list.length && h('p', { className: 'meta', textContent: 'No matches. Check the spelling, or keep your own title (no cover).' }),
    list?.map((m) => h('button', {
      type: 'button',
      className: 'match',
      onclick: () => {
        picks.set(p, m);
        matches.delete(p);
        drafts.set(`${p}:title`, m.name);
        render();
      },
    }, m.cover_url && h('img', { src: m.cover_url, alt: '' }),
    h('span', {}, m.name, h('span', { className: 'meta', textContent: ` ${[m.year, m.platforms.join(', ')].filter(Boolean).join(' · ')}` })))));
  el.dataset.matches = p;
  return el;
}

const showMatches = (p) => main.querySelector(`[data-matches="${p}"]`)?.replaceWith(matchList(p));

function titleInput(p) {
  const input = field(`${p}:title`, { placeholder: 'Game title', required: true, maxLength: 100, ariaLabel: 'Game title', autocomplete: 'off' });
  input.addEventListener('input', () => {
    picks.delete(p);
    matches.delete(p);
    showMatches(p);
    clearTimeout(timers.get(p));
    const q = input.value.trim();
    if (q.length < 2) return;
    // Waits for a pause in typing before searching.
    timers.set(p, setTimeout(() => quietly(async () => {
      const { results, enabled } = await api('GET', `/search?q=${encodeURIComponent(q)}`);
      if (drafts.get(`${p}:title`)?.trim() !== q || !enabled) return; // outdated answer, or search is off
      matches.set(p, results);
      showMatches(p);
    }), 400));
  });
  return input;
}

const titleFields = (p) => [
  titleInput(p),
  field(`${p}:platform`, { placeholder: 'Platform', maxLength: 40, ariaLabel: 'Platform', size: 12 }),
];

// The submitted values, with the id of the picked match if there is one.
const withPick = (p, values) => ({ ...values, igdb_id: picks.get(p)?.id });
function forget(p) {
  clearTimeout(timers.get(p));
  picks.delete(p);
  matches.delete(p);
}

function changeGame(g) {
  const p = `edit${g.id}`;
  const el = h('details', { className: 'edit', open: open.has(p) },
    h('summary', { className: 'meta', textContent: 'Change game' }),
    form({}, async (v) => {
      await api('PUT', `/games/${g.id}`, withPick(p, v));
      forget(p);
      open.delete(p);
    }, titleInput(p), submitButton('Save'), matchList(p)));
  el.addEventListener('toggle', () => (el.open ? open.add(p) : open.delete(p)));
  return el;
}
const deleteGame = (g) => board.me.is_admin && button('Delete game', async () => {
  if (!confirm(`Delete "${g.title}" with all its ratings and notes?`)) return;
  await api('DELETE', `/games/${g.id}`);
  await refresh();
}, 'small');

function currentSection(game) {
  return h('section', { className: 'hero' },
    h('h2', { textContent: '▶ Now playing' }),
    game ? [
      cover(game),
      h('h3', {}, gameName(game.title, game.igdb_url)),
      h('p', { className: 'meta', textContent: [game.platform, `since ${game.started_on}`].filter(Boolean).join(' · ') }),
      gameDetails(game),
      h('div', { className: 'row' }, button('Finish game', async () => {
        if (!confirm(`Move "${game.title}" to the log?`)) return;
        await api('POST', `/games/${game.id}/finish`);
        await refresh();
      }), deleteGame(game)),
      changeGame(game),
    ] : h('p', { textContent: 'INSERT COIN: no current game. Pick one!' }),
    // A new game can only be started once the current one is finished.
    !game && form({}, async (v) => {
      await api('POST', '/games', { ...withPick('new', v), current: true });
      forget('new');
    }, titleFields('new'), submitButton('Set current'), matchList('new')));
}

function logSection(games) {
  return h('section', {},
    h('h2', { textContent: `Game log (${games.length})` }),
    games.map((g) => {
      const el = h('details', { className: 'card', open: open.has(g.id) },
        h('summary', {}, h('b', { textContent: `★ ${average(g.id)}` }), cover(g), gameName(g.title, g.igdb_url),
          h('span', { className: 'meta', textContent: ` ${[g.platform, dates(g)].filter(Boolean).join(' · ')}` })),
        gameDetails(g), changeGame(g), deleteGame(g));
      el.addEventListener('toggle', () => (el.open ? open.add(g.id) : open.delete(g.id)));
      return el;
    }),
    h('p', { className: 'meta', textContent: 'Add an older game to the log:' }),
    form({}, async (v) => {
      await api('POST', '/games', withPick('old', v));
      forget('old');
    }, titleFields('old'),
      h('label', {}, 'From ', field('old:started_on', { type: 'date' })),
      h('label', {}, 'To ', field('old:ended_on', { type: 'date' })),
      submitButton('Add to log'), matchList('old')));
}

// Five bars, one per score, showing how many members gave it.
function spread(scores) {
  const counts = [1, 2, 3, 4, 5].map((s) => scores.filter((x) => x === s).length);
  const max = Math.max(...counts);
  return h('div', { className: 'spread' }, counts.map((n, i) => {
    const bar = h('i');
    bar.style.height = `${(n / max) * 4}rem`;
    return h('div', { title: `${n} × ${i + 1}/5` }, h('span', { textContent: n || '' }), bar, h('span', { className: 'meta', textContent: i + 1 }));
  }));
}

function scoreboardSection() {
  const rows = board.games.map((game) => {
    const scores = board.ratings.filter((r) => r.game_id === game.id && r.score).map((r) => r.score);
    return { game, scores, avg: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0 };
  }).sort((a, b) => b.avg - a.avg || b.scores.length - a.scores.length || a.game.title.localeCompare(b.game.title));

  return h('section', {},
    h('h2', { textContent: 'Scoreboard' }),
    !rows.length && h('p', { textContent: 'No games yet.' }),
    h('ol', { className: 'scores' }, rows.map(({ game, scores }) => {
      const key = `score${game.id}`;
      const tip = scores.length && h('details', { className: 'tip', open: open.has(key) },
        h('summary', { className: 'score', textContent: `★ ${average(game.id)}`, title: 'Show score spread' }),
        spread(scores));
      if (tip) {
        tip.addEventListener('toggle', () => (tip.open ? open.add(key) : open.delete(key)));
      }
      return h('li', {}, cover(game) || h('span', { className: 'cover' }), gameName(game.title, game.igdb_url, 'title'),
        tip || h('span', { className: 'meta', textContent: 'unrated' }));
    })));
}

const chosenPlatforms = () => JSON.parse(localStorage.getItem('platforms') || '[]');

// Fetches again only when the filter or the club's matched games have changed, or on demand.
function loadDiscovery(force) {
  const platforms = chosenPlatforms().join(',');
  const key = `${platforms}|${board.games.map((g) => g.igdb_id).filter(Boolean).sort()}`;
  if (!force && discovery?.key === key) return;
  const request = discovery = { key, data: discovery?.data, loading: true };
  quietly(async () => {
    try {
      const seen = JSON.parse(localStorage.getItem('seenWildcards') || '[]');
      request.data = await api('GET', `/discover?platforms=${platforms}&seen=${seen.join(',')}`);
      const shown = (request.data.wildcards ?? []).slice(0, 4).map((g) => g.id);
      localStorage.setItem('seenWildcards', JSON.stringify([...seen.filter((id) => !shown.includes(id)), ...shown].slice(-100)));
    } finally {
      request.loading = false;
      if (discovery === request && location.hash === '#discover') render();
    }
  });
}

// IGDB dates a game with only a release year as 31 December.
function expected(release) {
  const date = new Date(release * 1000);
  const [month, day] = [date.getUTCMonth(), date.getUTCDate()];
  return `Expected ${month === 11 && day === 31 ? date.getUTCFullYear() : date.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })}`;
}

const shortlisted = (igdbId, title) => board.shortlist.some((s) => (igdbId && s.igdb_id === igdbId) || s.title.toLowerCase() === title.toLowerCase());

function shortlistIcon(g) {
  const on = shortlisted(g.id, g.name);
  const label = on ? 'On the shortlist' : 'Add to shortlist';
  const el = button(on ? '✓' : '➕', async () => {
    await api('POST', '/shortlist', { igdb_id: g.id });
    await refresh();
  }, 'small icon');
  el.disabled = on;
  el.title = label;
  el.ariaLabel = `${label}: ${g.name}`;
  return el;
}

function shortlistSection() {
  const voters = (item) => board.votes.filter((v) => v.shortlist_id === item.id).map((v) => name(v.member_id));
  const mine = board.votes.find((v) => v.member_id === board.me.id)?.shortlist_id;
  const current = board.games.find((g) => g.is_current);
  const items = [...board.shortlist].sort((a, b) => voters(b).length - voters(a).length || a.id - b.id);

  return h('section', {},
    h('h2', { textContent: `Next game shortlist (${items.length}/5)` }),
    h('p', { className: 'meta', textContent: 'One vote each. Tap your vote again to take it back.' }),
    current && items.length > 0 && h('p', { className: 'meta', textContent: `Finish "${current.title}" before starting the next game.` }),
    !items.length && h('p', { textContent: 'Nothing yet. Add a game below or from Discover.' }),
    h('ul', { className: 'suggestions' }, items.map((item) => {
      const names = voters(item);
      const vote = button(`▲ ${names.length}`, async () => {
        await (mine === item.id ? api('DELETE', '/vote') : api('PUT', `/shortlist/${item.id}/vote`));
        await refresh();
      }, 'chip');
      vote.ariaPressed = String(mine === item.id);
      vote.ariaLabel = `Vote for ${item.title}, ${names.length} votes`;
      return h('li', {}, cover(item) || h('span', { className: 'cover' }), h('div', {},
        gameName(item.title, item.igdb_url),
        h('p', { className: 'meta', textContent: [item.platform, `added by ${name(item.added_by)}`].filter(Boolean).join(' · ') }),
        names.length > 0 && h('p', { textContent: `Votes: ${names.join(', ')}` }),
        h('div', { className: 'row' }, vote,
          !current && button('Play this', async () => {
            if (!confirm(`Make "${item.title}" the current game? Votes are reset.`)) return;
            await api('POST', '/games', { title: item.title, platform: item.platform, igdb_id: item.igdb_id ?? undefined, current: true });
            location.hash = '';
            await refresh();
          }, 'small'),
          button('Remove', async () => {
            if (!confirm(`Remove "${item.title}" from the shortlist?`)) return;
            await api('DELETE', `/shortlist/${item.id}`);
            await refresh();
          }, 'small'))));
    })),
    form({}, async (v) => {
      await api('POST', '/shortlist', withPick('short', v));
      forget('short');
    }, titleFields('short'), submitButton('Add to shortlist'), matchList('short')));
}

function suggestion(g, note) {
  return h('li', {}, cover(g) || h('span', { className: 'cover' }), h('div', {},
    gameName(g.name, g.url),
    h('p', { className: 'meta', textContent: [g.year, g.platforms.join(', ')].filter(Boolean).join(' · ') }),
    note && h('p', { textContent: note }),
    h('div', { className: 'row' }, shortlistIcon(g), button("Don't recommend", async () => {
      await api('POST', '/hidden', { igdb_id: g.id });
      await refresh();
    }, 'small'))));
}

function hiddenSection() {
  if (!board.hidden.length) return null;
  const el = h('details', { className: 'card', open: open.has('hidden') },
    h('summary', { textContent: `Hidden games (${board.hidden.length})` }),
    h('ul', {}, board.hidden.map((g) => h('li', { className: 'row' }, gameName(g.name, g.igdb_url),
      button('Undo', async () => {
        await api('DELETE', `/hidden/${g.igdb_id}`);
        await refresh();
        loadDiscovery(true);
        render();
      }, 'small')))));
  el.addEventListener('toggle', () => (el.open ? open.add('hidden') : open.delete('hidden')));
  return el;
}

// Opens and closes on its summary. Open unless this device closed it.
function remembered(key, summary, ...children) {
  const closed = () => new Set(JSON.parse(localStorage.getItem('collapsed') || '[]'));
  const el = h('details', { open: !closed().has(key) }, h('summary', {}, summary), ...children);
  el.addEventListener('toggle', () => {
    const next = closed();
    if (el.open) next.delete(key);
    else next.add(key);
    localStorage.setItem('collapsed', JSON.stringify([...next]));
  });
  return el;
}

const collapsible = (title, ...children) => h('section', {}, remembered(title, h('h2', { textContent: title }), ...children));

function discoverSections() {
  loadDiscovery();
  const { data, loading } = discovery;
  const chosen = chosenPlatforms();
  const filter = h('section', {},
    h('h2', { textContent: 'Platforms' }),
    h('div', { className: 'row' }, data?.platforms.map(([pid, label]) => {
      const el = button(label, () => {
        const next = chosen.includes(pid) ? chosen.filter((p) => p !== pid) : [...chosen, pid];
        localStorage.setItem('platforms', JSON.stringify(next));
        render();
      }, 'small chip');
      el.ariaPressed = String(chosen.includes(pid));
      return el;
    })),
    h('p', { className: 'meta', textContent: chosen.length ? 'Showing games available on all marked platforms.' : 'Nothing marked: all platforms.' }));

  if (loading) return [filter, h('section', {}, h('p', { textContent: 'Loading...' }))];
  if (!data?.enabled) return [filter, h('section', {}, h('p', { textContent: 'Recommendations are not available.' }))];

  // Also drops games hidden since the list was fetched, by anyone.
  const hidden = new Set(board.hidden.map((g) => g.igdb_id));
  // The server sends spares, so a hidden game's place is taken by the next one.
  const visible = (items, size = 8) => items.filter((g) => !hidden.has(g.id)).slice(0, size);
  const games = (title, help, items, note, empty, ...extra) => collapsible(title,
    h('p', { className: 'meta', textContent: help }),
    ...extra,
    items.length ? h('ul', { className: 'suggestions' }, items.map((g) => suggestion(g, note(g)))) : h('p', { textContent: empty }));

  const soonOnly = !!localStorage.getItem('soon');
  const upcoming = soonOnly ? data.soon : data.upcoming;

  return [
    filter,
    games('Picks', 'Similar to up to three games the club liked, drawn at random.', visible(data.picks),
      (g) => `Because of ${g.because.join(', ')}`,
      data.seeds.length ? 'Nothing found for these platforms.' : 'Needs a matched game with an average of 3.0 or higher.'),
    games('Wildcards', 'Acclaimed games outside your usual genres, drawn at random.', visible(data.wildcards, 4),
      (g) => `${g.genres.map((x) => x.name).join(', ')} · ${Math.round(g.rating)}/100`, 'Nothing found for these platforms.'),
    games('Trending', 'Popular on IGDB and Steam right now, newer games first in line.', visible(data.trending ?? []),
      () => '', data.trending ? 'Nothing found for these platforms.' : 'Unavailable right now.'),
    games('Upcoming', 'The most anticipated unreleased games.', visible(upcoming ?? []),
      (g) => expected(g.release), upcoming ? 'Nothing found for these platforms.' : 'Unavailable right now.',
      h('div', { className: 'row' }, [['Any date', false], ['Next 60 days', true]].map(([label, value]) => {
        const el = button(label, () => {
          localStorage.setItem('soon', value ? '1' : '');
          render();
        }, 'small chip');
        el.ariaPressed = String(soonOnly === value);
        return el;
      }))),
    button('Shuffle picks and wildcards', () => { loadDiscovery(true); render(); }),
    hiddenSection(),
  ].filter(Boolean);
}

async function showLink(url, label) {
  const { token } = await api('POST', url);
  inviteLink = { label, url: `${location.origin}/#invite=${token}` };
  render();
  main.querySelector('#link').focus(); // scrolls to the link and selects it
}

async function loadSubscription() {
  if (!pushSupported) return;
  await worker;
  const registration = await navigator.serviceWorker.ready;
  subscription = Notification.permission === 'granted' ? await registration.pushManager.getSubscription() : null;
  // Sent again on every start, in case the server dropped it (password reset, another member on this device).
  if (subscription) await api('POST', '/subscription', subscription.toJSON());
  render();
}

async function enablePush() {
  // Must be the first thing after the tap, or iOS will not show the prompt.
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked in your device settings.');
  const registration = await navigator.serviceWorker.ready;
  const created = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: board.pushKey });
  await api('POST', '/subscription', created.toJSON());
  subscription = created;
  render();
}

async function disablePush() {
  if (!subscription) return;
  await api('DELETE', '/subscription', { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
  subscription = null;
  render();
}

// A bell in the header: crossed out while notifications are off for this device.
function bell() {
  if (!board.pushKey) return null;
  const label = subscription ? 'Turn notifications off' : 'Turn notifications on';
  const el = button(subscription ? '🔔' : '🔕', () => {
    if (subscription) return disablePush();
    if (pushSupported) return enablePush();
    throw new Error('For notifications on iPhone (iOS 16.4+): Share > Add to Home Screen, then open the app from there.');
  }, 'small bell');
  el.title = label;
  el.ariaLabel = label;
  return el;
}

function membersSection() {
  return h('section', {},
    h('h2', { textContent: 'Members' }),
    h('ul', {}, board.members.map((m) => h('li', { className: 'row' },
      `${m.username}${m.is_admin ? ' (admin)' : ''}${m.active ? '' : ' (removed)'}`,
      board.me.is_admin && m.active && button('Password link', () => showLink(`/members/${m.id}/reset`, `Password reset link for ${m.username}`), 'small'),
      board.me.is_admin && m.id !== board.me.id && button(m.active ? 'Remove' : 'Restore', async () => {
        if (m.active && !confirm(`Remove ${m.username} from the club?`)) return;
        await api('PUT', `/members/${m.id}`, { active: !m.active });
        await refresh();
      }, 'small')))),
    board.me.is_admin && button('Create invite link', () => showLink('/invites', 'Invite link')),
    inviteLink && h('p', {}, `${inviteLink.label} (works once, for 7 days):`,
      h('input', { id: 'link', readOnly: true, value: inviteLink.url, size: 60, onfocus: (e) => e.target.select(), ariaLabel: 'Invite link' })));
}

function render() {
  const focused = document.activeElement?.dataset?.key;
  const current = board.games.find((g) => g.is_current);
  const scoreboard = location.hash === '#scoreboard';
  const discovering = location.hash === '#discover';
  const shortlisting = location.hash === '#shortlist';
  const link = (href, textContent, here) => h('a', { href, textContent, ariaCurrent: here ? 'page' : null });
  nav.replaceChildren(link('#', 'Board', !scoreboard && !discovering && !shortlisting), ' ', link('#shortlist', 'Shortlist', shortlisting), ' ', link('#scoreboard', 'Scoreboard', scoreboard), ' ',
    link('#discover', 'Discover', discovering), ' ', h('span', { className: 'meta', textContent: `Player: ${board.me.username} ` }),
    bell() ?? '', ' ', button('Log out', async () => { await disablePush(); await api('POST', '/logout'); location.reload(); }, 'small'));
  main.replaceChildren(...(shortlisting ? [shortlistSection()] : discovering ? discoverSections() : scoreboard ? [scoreboardSection()]
    : [currentSection(current), logSection(board.games.filter((g) => !g.is_current)), membersSection()]),
    h('footer', { className: 'meta' }, 'Cover art from ', h('a', { href: 'https://www.igdb.com', textContent: 'IGDB', target: '_blank', rel: 'noopener' })));
  if (focused) main.querySelector(`[data-key="${focused}"]`)?.focus();
}

async function refresh() {
  try {
    board = await api('GET', '/board');
  } catch (err) {
    if (err.status !== 401) throw err;
    events?.close();
    board = null;
    return authScreen();
  }
  render();
}

async function start() {
  await refresh();
  if (!board) return;
  events = new EventSource('/api/events');
  events.onmessage = () => quietly(refresh);
  // Catches up on anything missed while disconnected.
  events.onopen = () => quietly(refresh);
  await quietly(loadSubscription);
}

function authCard(title, url, extra, { askName = true, newPassword = false } = {}) {
  nav.replaceChildren();
  main.replaceChildren(h('section', { className: 'hero' },
    h('h2', { textContent: title }),
    form({ className: 'stack' }, async (v) => {
      await api('POST', url, { ...v, ...extra });
      history.replaceState(null, '', '/');
      await start();
    },
    askName && field('auth:username', { placeholder: 'Player name', required: true, autocomplete: 'username', ariaLabel: 'Player name' }),
    url === '/setup' && field('auth:code', { placeholder: 'Setup code', required: true, type: 'password', ariaLabel: 'Setup code' }),
    field('auth:password', { placeholder: 'Password', type: 'password', required: true, minLength: newPassword ? 8 : 0, autocomplete: newPassword ? 'new-password' : 'current-password', ariaLabel: 'Password' }),
    submitButton('Press start'))));
}

async function authScreen() {
  const token = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (token) {
    try {
      const { resetFor } = await api('POST', '/invite/check', { token });
      return authCard(resetFor ? `New password for ${resetFor}` : "You're invited!", '/invite/accept', { token }, { askName: !resetFor, newPassword: true });
    } catch (err) { showError(err); }
  }
  const { needsSetup } = await api('GET', '/status');
  if (needsSetup) return authCard('Create the admin', '/setup', {}, { newPassword: true });
  authCard('Members only', '/login', {});
}

window.addEventListener('hashchange', () => {
  if (location.hash.startsWith('#invite=')) location.reload();
  else if (board) render();
});
pullToRefresh(() => [...drafts.values()].some(Boolean));
act(start);
