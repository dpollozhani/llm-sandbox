# Bockarna Snuse Game Club

Invite-only game tracker: one current game to rate and discuss, plus a log of played games.

## Deploy for free (Render + Neon)

1. Create a free project at https://neon.tech (region Frankfurt) and copy its connection string.
   Don't use Render's free Postgres: it is deleted after 30 days.
2. In Render: **New > Blueprint**, select this repo (`render.yaml`). Set `DATABASE_URL` for
   `bockarna-club` to the connection string.
3. Open the service's **Environment** tab and copy `SETUP_CODE`.
4. Open the site and create the admin account with that code.
5. Invite members with **Create invite link** (single use, valid 7 days).

The free web service sleeps after 15 idle minutes, so the next visit takes up to a minute.
Run one instance only: live updates are held in memory.

## Discover

All lists leave out games the club already has or has marked **Don't recommend** (undo under
**Hidden games**), honour the platform filter (a game must be on every marked platform) and use only games matched
to IGDB.

**Picks.** A game counts as liked when its average score is at least 3.5, or nobody has scored it yet.
It gives `average - 2.5` points (0.5 if unscored) to each game IGDB lists as similar to it. The 8 with
the most points are shown; ties go to the higher IGDB rating. If fewer than 8 pass the filters,
the search continues with games similar to those candidates, at most 3 levels deep. Closer levels
always rank first, and points are passed down.

**Wildcards.** The pool is the 500 top-rated games on IGDB, among those rated 80/100 or more by at
least 100 ratings, without editions and DLC. A genre is *familiar* if it is on 20% or more of the
club's games; a game with any familiar genre is dropped, as are the picks. 4 games are drawn at
random, never two with the same first-listed genre.

**Trending.** The 8 most visited of IGDB's top 200 pages right now that pass the filters.

**Upcoming.** The 8 unreleased games with the most IGDB "hypes" (follows before release).

## Notifications

Members are notified when a game is added, finished or switched, and when someone rates or writes a
note on the current game. Each device turns them on with the bell in the header. No setup is needed.

On iPhone (iOS 16.4+), first use **Share > Add to Home Screen**, open the app from there, sign in
and tap the bell.

## Cover art

1. At https://dev.twitch.tv/console/apps register an app (needs two-factor login): redirect URL
   your site's `https://` address (unused, but required), client type **Confidential**.
2. Set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in the service's **Environment** tab.

While typing a title, members pick the right match from IGDB (free for non-commercial use), which
sets the official title and cover. A title that is not picked is saved as typed, without a cover.
**Change game** corrects an entry and keeps its ratings and notes.

## Run locally

    npm install
    DATABASE_URL=postgres://localhost/bockarna SETUP_CODE=dev npm start

Tests need a disposable database (its tables are dropped):

    TEST_DATABASE_URL=postgres://localhost/bockarna_test npm test
