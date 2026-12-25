import { openDb } from './db.js';
import { createApp } from './app.js';
import { createCoverFinder } from './covers.js';

const { DATABASE_URL, SETUP_CODE, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

const db = await openDb(DATABASE_URL);
const findCover = createCoverFinder({ clientId: TWITCH_CLIENT_ID, clientSecret: TWITCH_CLIENT_SECRET });
const app = createApp(db, { setupCode: SETUP_CODE, findCover });
app.listen(PORT, () => console.log(`Listening on ${PORT}`));
app.locals.backfillCovers().catch((err) => console.error('cover backfill failed:', err.message));
