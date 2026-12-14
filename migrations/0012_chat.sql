CREATE TABLE chatTurns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  userId TEXT NOT NULL,
  thread TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  evidence TEXT NOT NULL CHECK (json_valid(evidence))
);
CREATE INDEX chatThread ON chatTurns(userId,thread,id);
CREATE INDEX chatExpiry ON chatTurns(expiresAt);
