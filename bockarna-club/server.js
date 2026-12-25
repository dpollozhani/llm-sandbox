import { openDb } from './db.js';
import { createApp } from './app.js';

const { DATABASE_URL, SETUP_CODE, PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');

const db = await openDb(DATABASE_URL);
createApp(db, { setupCode: SETUP_CODE }).listen(PORT, () => console.log(`Listening on ${PORT}`));
