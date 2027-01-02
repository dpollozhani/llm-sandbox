import pg from 'pg';

// Return DATE columns as 'YYYY-MM-DD' strings, so no time zone can shift them.
pg.types.setTypeParser(1082, (v) => v);

const schema = `
CREATE TABLE IF NOT EXISTS members (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT false,
  active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY,
  member_id INT REFERENCES members(id),  -- set for password resets, null for new members
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  member_id INT NOT NULL REFERENCES members(id),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS vapid (id INT PRIMARY KEY, keys TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (
  endpoint TEXT PRIMARY KEY,  -- one per browser or installed app
  member_id INT NOT NULL REFERENCES members(id),
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
-- Games the club does not want recommended.
CREATE TABLE IF NOT EXISTS hidden_games (igdb_id INT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS games (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  is_current BOOLEAN NOT NULL DEFAULT false,
  started_on DATE,
  ended_on DATE
);
ALTER TABLE games ADD COLUMN IF NOT EXISTS cover_url TEXT;
ALTER TABLE games ADD COLUMN IF NOT EXISTS igdb_id INT;
CREATE UNIQUE INDEX IF NOT EXISTS one_current_game ON games (is_current) WHERE is_current;
-- Candidates for the next game, with one vote per member.
CREATE TABLE IF NOT EXISTS shortlist (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  igdb_id INT,
  cover_url TEXT,
  added_by INT NOT NULL REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS votes (
  member_id INT PRIMARY KEY REFERENCES members(id),
  shortlist_id INT NOT NULL REFERENCES shortlist(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ratings (
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  member_id INT NOT NULL REFERENCES members(id),
  score INT CHECK (score BETWEEN 1 AND 5),
  hours NUMERIC(7,1) CHECK (hours >= 0),
  PRIMARY KEY (game_id, member_id)
);
CREATE TABLE IF NOT EXISTS notes (
  id SERIAL PRIMARY KEY,
  game_id INT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  member_id INT NOT NULL REFERENCES members(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Moves ratings from the old 1-10 scale to 1-5, rounding halves up. Runs once; the originals are kept.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ratings'::regclass
             AND conname = 'ratings_score_check' AND pg_get_constraintdef(oid) LIKE '%10%') THEN
    ALTER TABLE ratings DROP CONSTRAINT ratings_score_check;
    ALTER TABLE ratings ADD COLUMN score_out_of_10 INT;
    UPDATE ratings SET score_out_of_10 = score, score = (score + 1) / 2;
    ALTER TABLE ratings ADD CONSTRAINT ratings_score_check CHECK (score BETWEEN 1 AND 5);
  END IF;
END $$;
ALTER TABLE games ADD COLUMN IF NOT EXISTS igdb_url TEXT;
ALTER TABLE shortlist ADD COLUMN IF NOT EXISTS igdb_url TEXT;
ALTER TABLE hidden_games ADD COLUMN IF NOT EXISTS igdb_url TEXT;
-- A member's own end state for a game, separate from the club finishing it.
ALTER TABLE ratings ADD COLUMN IF NOT EXISTS status TEXT CHECK (status IN ('completed', 'abandoned'));
ALTER TABLE ratings ADD COLUMN IF NOT EXISTS remark TEXT;
`;

export async function openDb(connectionString) {
  const pool = new pg.Pool({ connectionString });
  // An idle connection dropped by the server must not crash the process.
  pool.on('error', (err) => console.error('database connection error:', err.message));
  await pool.query(schema);
  return pool;
}

export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
