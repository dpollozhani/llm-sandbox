// Game search and cover art from IGDB (https://api-docs.igdb.com), which authenticates with Twitch app credentials.
const FIELDS = 'fields name, url, first_release_date, platforms.abbreviation, cover.image_id;';
const DETAILS = 'fields name, url, first_release_date, total_rating, genres.name, platforms.abbreviation, cover.image_id;';
const list = (ids) => `(${ids.map(Number).join(',')})`;

const toGame = (g) => ({
  id: g.id,
  name: g.name,
  year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null,
  platforms: (g.platforms ?? []).map((p) => p.abbreviation).filter(Boolean),
  cover_url: g.cover?.image_id
    ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${encodeURIComponent(g.cover.image_id)}.jpg`
    : null,
  release: g.first_release_date ?? null,
  platform_ids: (g.platforms ?? []).map((p) => p.id),
  genres: g.genres ?? [],
  similar: g.similar_games ?? [],
  rating: g.total_rating ?? 0,
  url: g.url?.startsWith('https://www.igdb.com/') ? g.url : null,
});

export function createGameSource({ clientId, clientSecret, fetch = globalThis.fetch }) {
  if (!clientId || !clientSecret) return null;
  let token, expires = 0;

  const request = async (url, options) => {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000), ...options });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res.json();
  };

  // IGDB allows four requests a second.
  let free = 0;
  const throttle = async () => {
    const wait = Math.max(0, free - Date.now());
    free = Date.now() + wait + 260;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  };

  const call = async (endpoint, body) => {
    if (Date.now() >= expires) {
      const data = await request('https://id.twitch.tv/oauth2/token', {
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
      });
      token = data.access_token;
      expires = Date.now() + (data.expires_in - 60) * 1000;
    }
    await throttle();
    return request(`https://api.igdb.com/v4/${endpoint}`, {
      headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
      body,
    });
  };
  const query = async (body) => (await call('games', body)).map(toGame);

  // Recommendations repeat the same questions, so their answers are kept for an hour.
  const cache = new Map();
  const cached = async (body, ask = query) => {
    const hit = cache.get(body);
    if (hit && hit.until > Date.now()) return hit.games;
    const games = await ask(body);
    if (cache.size >= 50) cache.clear();
    cache.set(body, { games, until: Date.now() + 3_600_000 });
    return games;
  };
  const on = (platforms) => (platforms.length ? ` & platforms = [${platforms.map(Number).join(',')}]` : ''); // [] means all of them

  return {
    search: (title) => query(`search "${title.replace(/["\\]/g, ' ')}"; ${FIELDS} limit 8;`),
    related: (ids) => cached(`fields similar_games, genres.name; where id = ${list(ids)}; limit 500;`),
    byIds: (ids, platforms) => cached(`${DETAILS} where id = ${list(ids.slice(0, 500))}${on(platforms)}; limit 500;`),
    // Well rated games, editions and DLC left out. Read in pages of 500, the most IGDB returns at once.
    acclaimed: async (platforms) => {
      const games = [];
      for (let offset = 0; offset < 2000; offset += 500) {
        const page = await cached(`${DETAILS} where total_rating >= 75 & total_rating_count >= 50 & parent_game = null & version_parent = null${on(platforms)}; sort total_rating desc; limit 500; offset ${offset};`);
        games.push(...page);
        if (page.length < 500) break;
      }
      return games;
    },
    // Game ids ranked highest first on one of IGDB's PopScore primitives.
    popular: (type) => cached(`fields game_id; where popularity_type = ${Number(type)}; sort value desc; limit 200;`,
      async (body) => (await call('popularity_primitives', body)).map((p) => p.game_id)),
    // The same primitive for particular games, highest first. Games without a figure are missing.
    popularity: (type, ids) => cached(`fields game_id; where popularity_type = ${Number(type)} & game_id = ${list(ids.slice(0, 500))}; sort value desc; limit 500;`,
      async (body) => (await call('popularity_primitives', body)).map((p) => p.game_id)),
    // Unreleased games that most people are waiting for. `after` and `before` are Unix times.
    upcoming: (after, platforms, before) => cached(`${DETAILS} where first_release_date > ${Number(after)}${before ? ` & first_release_date <= ${Number(before)}` : ''} & hypes > 0 & parent_game = null & version_parent = null${on(platforms)}; sort hypes desc; limit 50;`),
    links: (ids) => query(`fields url; where id = ${list(ids.slice(0, 500))}; limit 500;`),
    get: async (id) => (await query(`where id = ${Number(id)}; ${FIELDS}`))[0] ?? null,
  };
}
