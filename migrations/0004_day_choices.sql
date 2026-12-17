-- The user's own word on whether a day counts towards averages over several days (DR-66). A day with no row follows the
-- rule; a row overrules it. Every row belongs to one user, taken from a verified Google ID token (DR-24).

CREATE TABLE day_choices (
  user_id TEXT NOT NULL,
  -- YYYY-MM-DD, in the user's own calendar.
  day TEXT NOT NULL,
  -- 1 to count the day, 0 to leave it out.
  counts INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
