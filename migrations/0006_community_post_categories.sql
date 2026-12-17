ALTER TABLE community_posts
  ADD COLUMN category TEXT NOT NULL DEFAULT 'other'
  CHECK (category IN ('pothole', 'rough-road', 'speed-bump', 'debris', 'flooding', 'other'));
