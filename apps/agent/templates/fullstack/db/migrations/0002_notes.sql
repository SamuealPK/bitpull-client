-- Each person's own notes: an example table. A new table or change goes in a NEW numbered file.
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_user ON notes (user_id, created_at);
