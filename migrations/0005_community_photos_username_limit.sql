ALTER TABLE community_posts ADD COLUMN photo_key TEXT;

ALTER TABLE users ADD COLUMN username_changes_used INTEGER NOT NULL DEFAULT 0
  CHECK (username_changes_used BETWEEN 0 AND 2);
