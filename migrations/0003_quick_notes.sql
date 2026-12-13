-- Quick notes (#164): a line of text or a photo, filed when something is eaten and logged properly later. Every row
-- belongs to one user, taken from a verified Google ID token (DR-24). Logging or dismissing a note deletes its row.

CREATE TABLE notes (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  text TEXT NOT NULL,
  -- A JPEG data URL, or NULL for a note with text only.
  photo TEXT,
  -- When it was eaten, in ms since the epoch.
  time INTEGER NOT NULL,
  -- BREAKFAST, LUNCH, DINNER or SNACK, or NULL for none.
  meal_type TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
