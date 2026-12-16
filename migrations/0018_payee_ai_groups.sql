CREATE TABLE payeeAiGroups (
  userId TEXT NOT NULL,
  name TEXT NOT NULL,
  "group" TEXT,
  confidence REAL,
  model TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY (userId, name)
) WITHOUT ROWID;

CREATE TRIGGER home_ai_group_insert AFTER INSERT ON payeeAiGroups
WHEN NEW."group" IS NOT NULL
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_ai_group_update AFTER UPDATE OF "group" ON payeeAiGroups
WHEN OLD."group" IS NOT NEW."group"
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;
