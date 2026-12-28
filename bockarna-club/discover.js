// Recommendations from the club's own history. "Picks" lean into what the club likes;
// "wildcards" deliberately step outside it.

// IGDB platform ids.
export const PLATFORMS = [
  [6, 'PC'], [14, 'Mac'], [167, 'PS5'], [48, 'PS4'], [169, 'Xbox Series'], [49, 'Xbox One'],
  [508, 'Switch 2'], [130, 'Switch'], [39, 'iOS'], [34, 'Android'],
];

const LIKED = 3.5;          // lowest average score that counts as liked
const UNRATED_WEIGHT = 0.5; // the club chose it, but nobody has scored it
const FREQUENT = 0.2;       // a genre on this share of club games is familiar
const PICKS = 8;
const WILDCARDS = 4;
const CURRENT = 8;          // games in each of the trending and upcoming lists

// club: [{ igdb_id, title, avg }], where avg is null for an unrated game.
export async function discover(source, club, platforms, hidden = [], random = Math.random, now = Date.now()) {
  const played = new Set(club.map((g) => g.igdb_id));
  const known = club.length ? await source.related([...played]) : [];
  const blocked = new Set(hidden);
  const wanted = (game) => !played.has(game.id) && !blocked.has(game.id)
    && (!platforms.length || game.platform_ids.some((p) => platforms.includes(p)));

  // Each liked game gives its weight to every game IGDB calls similar to it.
  const scores = new Map();
  for (const seed of club) {
    if (seed.avg !== null && seed.avg < LIKED) continue;
    const weight = seed.avg === null ? UNRATED_WEIGHT : seed.avg - 2.5; // 3.5 gives 1, 5 gives 2.5
    for (const id of known.find((g) => g.id === seed.igdb_id)?.similar ?? []) {
      const entry = scores.get(id) ?? { score: 0, because: [] };
      entry.score += weight;
      entry.because.push(seed.title);
      scores.set(id, entry);
    }
  }
  const candidates = [...scores.keys()].filter((id) => !played.has(id));
  const found = candidates.length ? await source.byIds(candidates, platforms) : [];
  const picks = found.filter(wanted)
    .map((g) => ({ ...g, ...scores.get(g.id) }))
    .sort((a, b) => b.score - a.score || b.rating - a.rating)
    .slice(0, PICKS);

  const counts = new Map();
  for (const game of known) {
    for (const genre of game.genres) counts.set(genre.id, (counts.get(genre.id) ?? 0) + 1);
  }
  const familiar = new Set([...counts].filter(([, n]) => n >= known.length * FREQUENT).map(([id]) => id));
  const picked = new Set(picks.map((g) => g.id));
  const pool = (await source.acclaimed(platforms)).filter((g) => wanted(g) && !picked.has(g.id)
    && g.genres.length && !g.genres.some((genre) => familiar.has(genre.id)));

  // Random draws, never two wildcards with the same first genre.
  const wildcards = [];
  let left = pool;
  while (wildcards.length < WILDCARDS && left.length) {
    const game = left[Math.floor(random() * left.length)];
    wildcards.push(game);
    left = left.filter((g) => g.genres[0].id !== game.genres[0].id);
  }
  // These two come from IGDB as they are. If one fails, the rest of the page still works.
  const optional = async (list) => {
    try {
      return (await list()).filter(wanted).slice(0, CURRENT);
    } catch (err) {
      console.error('game source failed:', err.message);
      return null;
    }
  };
  const [trending, upcoming] = await Promise.all([
    optional(async () => {
      const ids = await source.trending();
      const games = new Map((await source.byIds(ids, platforms)).map((g) => [g.id, g]));
      return ids.map((id) => games.get(id)).filter(Boolean); // keeps the popularity order
    }),
    // Rounded down to the day, so the answer can be cached.
    optional(() => source.upcoming(Math.floor(now / 86_400_000) * 86_400, platforms)),
  ]);
  return { picks, wildcards, trending, upcoming };
}
