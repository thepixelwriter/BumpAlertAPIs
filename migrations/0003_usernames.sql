ALTER TABLE users ADD COLUMN username TEXT;

UPDATE users
SET username = 'roaduser' || rowid
WHERE username IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase
  ON users(username COLLATE NOCASE);
