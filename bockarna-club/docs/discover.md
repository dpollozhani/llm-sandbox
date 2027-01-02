# Discover

Game suggestions from IGDB. Needs the Twitch credentials (see the [main README](../README.md)) and,
for Picks and the familiar genres, games matched to IGDB.

## Rules for all four lists

- Games the club already has are left out.
- Games marked **Don't recommend** are left out, for everyone. Undo under **Hidden games**.
- **Platforms:** with nothing marked, all platforms count. Otherwise a game must be available on
  **every** marked platform. The choice is remembered per device.
- Each list shows at most 8 games, wildcards at most 4. Hiding one brings in the next.
- Each list can be collapsed; this is remembered per device.

## Picks

1. Up to 3 games are drawn at random from the club's games averaging 3.0 or higher. Unrated games
   do not take part.
2. Each gives `average - 2.5` points (0.5 to 2.5) to every game IGDB lists as similar to it. Points
   for the same game add up.
3. Games passing the rules above are ranked by points, then IGDB rating.
4. If there are fewer than 8, the search continues with games similar to the previous level's, at
   most 3 levels in total. Closer levels always rank first, and points are passed down.

"Because of" names the drawn games that led to the suggestion.

## Wildcards

The counterweight to Picks.

1. **Pool:** IGDB games rated 75/100 or more from at least 50 ratings, without editions and DLC,
   up to the 2000 highest rated.
2. **Familiar genres:** genres on 20% or more of the club's matched games, rated or not. With 5 or
   fewer games, one appearance is enough.
3. A game stays if at least half of its genres are not familiar. Games with no genre, and Picks,
   are dropped.
4. 4 are drawn at random, each with a different unfamiliar genre while possible. Wildcards you have
   seen lately (up to 100, per device) are drawn again only when nothing else is left.

## Trending

Built from two IGDB PopScore signals, updated by IGDB every 24 hours: **page visits** and
**Steam 24h peak players**.

1. The top 200 of either signal are the candidates. Both figures are then looked up for each of
   them.
2. In each signal, a candidate earns from 1 point (highest) down to almost 0 (lowest). Games with a
   Steam figure score `0.6 x Steam + 0.4 x visits`; games without one score on visits alone.
3. The score is divided by the game's age in years, if older than one year. A 4-year-old game keeps
   a quarter of its score.
4. The first 8 that pass the rules above are shown.

## Upcoming

Unreleased games with the most IGDB "hypes" (follows before release). A game with only a release
year shows as "Expected 2027".

**Next 60 days** shows only games releasing within 60 days, ordered the same way. Games dated 31
December are left out there, since that is how IGDB marks a game with only a release year.

## When the lists change

They are fetched when you open the page, and stay until you:

- tap **Shuffle picks and wildcards**, or reload the app,
- change platforms or undo a hidden game,
- or the club's matched games change.

A new score alone does not refetch. The server reuses IGDB's answers for up to an hour.
