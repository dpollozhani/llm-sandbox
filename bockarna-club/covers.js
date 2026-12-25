// Game search and cover art from IGDB (https://api-docs.igdb.com), which authenticates with Twitch app credentials.
const FIELDS = 'fields name, first_release_date, platforms.abbreviation, cover.image_id;';

const toGame = (g) => ({
  id: g.id,
  name: g.name,
  year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null,
  platforms: (g.platforms ?? []).map((p) => p.abbreviation).filter(Boolean),
  cover_url: g.cover?.image_id
    ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${encodeURIComponent(g.cover.image_id)}.jpg`
    : null,
});

export function createGameSource({ clientId, clientSecret, fetch = globalThis.fetch }) {
  if (!clientId || !clientSecret) return null;
  let token, expires = 0;

  const request = async (url, options) => {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000), ...options });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res.json();
  };

  const query = async (body) => {
    if (Date.now() >= expires) {
      const data = await request('https://id.twitch.tv/oauth2/token', {
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
      });
      token = data.access_token;
      expires = Date.now() + (data.expires_in - 60) * 1000;
    }
    const games = await request('https://api.igdb.com/v4/games', {
      headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
      body,
    });
    return games.map(toGame);
  };

  return {
    search: (title) => query(`search "${title.replace(/["\\]/g, ' ')}"; ${FIELDS} limit 8;`),
    get: async (id) => (await query(`where id = ${Number(id)}; ${FIELDS}`))[0] ?? null,
  };
}
