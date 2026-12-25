// Cover art from IGDB (https://api-docs.igdb.com), which authenticates with Twitch app credentials.
export function createCoverFinder({ clientId, clientSecret, fetch = globalThis.fetch }) {
  if (!clientId || !clientSecret) return null;
  let token, expires = 0;

  const request = async (url, options) => {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000), ...options });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return res.json();
  };

  return async function findCover(title) {
    if (Date.now() >= expires) {
      const data = await request('https://id.twitch.tv/oauth2/token', {
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
      });
      token = data.access_token;
      expires = Date.now() + (data.expires_in - 60) * 1000;
    }
    const games = await request('https://api.igdb.com/v4/games', {
      headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
      body: `search "${title.replace(/["\\]/g, ' ')}"; fields name, cover.image_id; limit 10;`,
    });
    // An exact title wins over IGDB's own ranking, which may put a sequel or DLC first.
    const withCover = games.filter((g) => g.cover?.image_id);
    const best = withCover.find((g) => g.name.toLowerCase() === title.toLowerCase()) ?? withCover[0];
    return best ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${encodeURIComponent(best.cover.image_id)}.jpg` : null;
  };
}
