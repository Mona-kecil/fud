-- Tanya Fud sends a question and its query results to DeepSeek only after the Owner chooses a mode.
CREATE TABLE askAccess (
  userId TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('off','supervised','full'))
) WITHOUT ROWID;

CREATE TRIGGER home_ask_insert AFTER INSERT ON askAccess
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_ask_update AFTER UPDATE ON askAccess
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;
