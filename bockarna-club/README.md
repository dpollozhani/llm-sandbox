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
