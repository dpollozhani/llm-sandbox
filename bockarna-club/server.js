import { openDb } from './db.js';
import { createApp } from './app.js';
import { createGameSource } from './covers.js';

const { DATABASE_URL, SETUP_CODE, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

const db = await openDb(DATABASE_URL);
const gameSource = createGameSource({ clientId: TWITCH_CLIENT_ID, clientSecret: TWITCH_CLIENT_SECRET });
const app = createApp(db, { setupCode: SETUP_CODE, gameSource });
app.listen(PORT, () => console.log(`Listening on ${PORT}`));
