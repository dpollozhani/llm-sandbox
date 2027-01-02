// Recommendations from the club's own history. "Picks" lean into what the club likes;
// "wildcards" deliberately step outside it.

// IGDB platform ids.
export const PLATFORMS = [
  [6, 'PC'], [14, 'Mac'], [167, 'PS5'], [48, 'PS4'], [169, 'Xbox Series'], [49, 'Xbox One'],
  [508, 'Switch 2'], [130, 'Switch'], [39, 'iOS'], [34, 'Android'],
];

const LIKED = 3.0;          // lowest average score that counts as liked
const SEEDS = 3;            // liked games that Picks are based on, drawn at random
const FREQUENT = 0.2;       // a genre on this share of club games is familiar
const PICKS = 8;
const MAX_DEPTH = 3;        // how far picks may walk along "similar games"
const WILDCARDS = 4;
const SPARES = 8;           // extra games per list, to fill the place of one that gets hidden
const CURRENT = 8;          // games in each of the trending and upcoming lists
const VISITS = 1;           // PopScore primitives: IGDB page visits
const STEAM_PEAK = 5;       // and Steam 24h peak players
const STEAM_WEIGHT = 0.6;   // for games with a Steam figure; page visits make up the rest
const YEAR = 31_557_600;    // seconds
const SOON_DAYS = 60;

// club: [{ igdb_id, title, avg }], where avg is null for an unrated game.
// `seen` holds wildcards shown lately, which are drawn again only when nothing else is left.
export async function discover(source, club, platforms, hidden = [], random = Math.random, now = Date.now(), seen = []) {
  const played = new Set(club.map((g) => g.igdb_id));
  const known = club.length ? await source.related([...played]) : [];
  const blocked = new Set(hidden);
  const wanted = (game) => !played.has(game.id) && !blocked.has(game.id)
    && platforms.every((p) => game.platform_ids.includes(p));

  const liked = club.filter((g) => g.avg !== null && g.avg >= LIKED);
  const seeds = [];
  while (seeds.length < SEEDS && liked.length) seeds.push(...liked.splice(Math.floor(random() * liked.length), 1));

  // Level 1: each of them gives its weight to every game IGDB calls similar to it.
  let level = new Map();
  const give = (id, score, because) => {
    const entry = level.get(id) ?? { score: 0, because: new Set() };
    entry.score += score;
    for (const title of because) entry.because.add(title);
    level.set(id, entry);
  };
  for (const seed of seeds) {
    const weight = seed.avg - 2.5; // 3 gives 0.5, 5 gives 2.5
    for (const id of known.find((g) => g.id === seed.igdb_id)?.similar ?? []) {
      if (!played.has(id)) give(id, weight, [seed.title]);
    }
  }

  // While picks are missing, walk on to the games similar to the previous level's.
  const picks = [];
  const visited = new Set(played);
  for (let depth = 1; level.size; depth++) {
    const ids = [...level.keys()].slice(0, 500);
    for (const id of ids) visited.add(id);
    const found = (await source.byIds(ids, platforms)).filter(wanted)
      .map((g) => ({ ...g, score: level.get(g.id).score, because: [...level.get(g.id).because] }))
      .sort((a, b) => b.score - a.score || b.rating - a.rating);
    picks.push(...found.slice(0, PICKS + SPARES - picks.length)); // a closer level always ranks first
    if (picks.length >= PICKS || depth === MAX_DEPTH) break;

    const parents = level;
    level = new Map();
    for (const game of await source.related(ids.filter((id) => !blocked.has(id)))) {
      const parent = parents.get(game.id);
      for (const id of game.similar) {
        if (parent && !visited.has(id)) give(id, parent.score, parent.because);
      }
    }
  }

  const counts = new Map();
  for (const game of known) {
    for (const genre of game.genres) counts.set(genre.id, (counts.get(genre.id) ?? 0) + 1);
  }
  const familiar = new Set([...counts].filter(([, n]) => n >= known.length * FREQUENT).map(([id]) => id));
  const picked = new Set(picks.map((g) => g.id));
  const unfamiliar = (g) => g.genres.filter((genre) => !familiar.has(genre.id));
  // At least half of a game's genres must be new to the club.
  const pool = (await source.acclaimed(platforms)).filter((g) => wanted(g) && !picked.has(g.id)
    && g.genres.length && unfamiliar(g).length * 2 >= g.genres.length);

  // Random draws, unseen games first. Each draw takes a new genre for as long as there is one.
  const wildcards = [];
  const used = new Set();
  const recent = new Set(seen);
  for (let left of [pool.filter((g) => !recent.has(g.id)), pool.filter((g) => recent.has(g.id))]) {
    while (wildcards.length < WILDCARDS + SPARES && left.length) {
      const fresh = left.filter((g) => !used.has(unfamiliar(g)[0].id));
      const from = fresh.length ? fresh : left;
      const game = from[Math.floor(random() * from.length)];
      wildcards.push(game);
      used.add(unfamiliar(game)[0].id);
      left = left.filter((g) => g !== game);
    }
  }

  // These two come from IGDB as they are. If one fails, the rest of the page still works.
  const optional = async (list) => {
    try {
      return (await list()).filter(wanted).slice(0, CURRENT + SPARES);
    } catch (err) {
      console.error('game source failed:', err.message);
      return null;
    }
  };
  // Rounded down to the day, so the answers can be cached.
  const today = Math.floor(now / 86_400_000) * 86_400;
  // IGDB dates a game with only a release year as 31 December, which says nothing about "soon".
  const yearOnly = (g) => new Date(g.release * 1000).toISOString().slice(5, 10) === '12-31';
  const [trending, upcoming, soon] = await Promise.all([
    optional(async () => {
      // The top of either ranking is a candidate. Both figures are then looked up for every
      // candidate, so that a game's Steam peak counts wherever it stands on Steam.
      const tops = await Promise.all([VISITS, STEAM_PEAK].map((type) => source.popular(type)));
      const ids = [...new Set(tops.flat())];
      if (!ids.length) return [];
      // A game earns up to 1 point per figure, by its place among the candidates.
      const [visits, steam] = (await Promise.all([VISITS, STEAM_PEAK].map((type) => source.popularity(type, ids))))
        .map((ranked) => new Map(ranked.map((id, place) => [id, 1 - place / ranked.length])));
      // Without a Steam figure, page visits decide alone. Divided by age in years, so that
      // long-running hits do not fill the list.
      const score = (g) => {
        const weight = steam.has(g.id) ? STEAM_WEIGHT : 0;
        const points = weight * (steam.get(g.id) ?? 0) + (1 - weight) * (visits.get(g.id) ?? 0);
        return points / Math.max(1, g.release ? (now / 1000 - g.release) / YEAR : 1);
      };
      return (await source.byIds(ids, platforms)).sort((a, b) => score(b) - score(a));
    }),
    optional(() => source.upcoming(today, platforms)),
    optional(async () => (await source.upcoming(today, platforms, today + SOON_DAYS * 86_400)).filter((g) => !yearOnly(g))),
  ]);
  return { seeds: seeds.map((s) => s.title), picks, wildcards, trending, upcoming, soon };
}
