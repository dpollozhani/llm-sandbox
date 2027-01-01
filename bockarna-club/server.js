import { openDb } from './db.js';
import { createApp } from './app.js';
import { createGameSource } from './covers.js';
import { createPush } from './push.js';

const { DATABASE_URL, SETUP_CODE, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

const db = await openDb(DATABASE_URL);
const gameSource = createGameSource({ clientId: TWITCH_CLIENT_ID, clientSecret: TWITCH_CLIENT_SECRET });
// Render sets RENDER_EXTERNAL_URL. Push services require some contact address.
const push = await createPush(db, process.env.RENDER_EXTERNAL_URL || 'mailto:admin@example.com');
const app = createApp(db, { setupCode: SETUP_CODE, gameSource, push });
app.listen(PORT, () => console.log(`Listening on ${PORT}`));
app.locals.backfillLinks().catch((err) => console.error('link backfill failed:', err.message));
