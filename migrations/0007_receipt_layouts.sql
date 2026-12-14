ALTER TABLE gmailConnections ADD COLUMN receiptRevision TEXT;
-- Bind the decision to this connection even if an older Worker replaces the mailbox.
ALTER TABLE gmailConnections ADD COLUMN receiptConnection TEXT;
ALTER TABLE gmailConnections ADD COLUMN receiptEnabled INTEGER NOT NULL DEFAULT 0 CHECK(receiptEnabled IN (0,1));

CREATE TABLE receiptAttempts (
  userId TEXT NOT NULL REFERENCES gmailConnections(userId) ON DELETE CASCADE,
  messageHash TEXT NOT NULL,
  attemptedAt INTEGER NOT NULL,
  layoutHash TEXT NOT NULL,
  selection TEXT CHECK (selection IS NULL OR json_valid(selection)),
  PRIMARY KEY(userId, messageHash)
);
CREATE INDEX receiptAttempts_layout ON receiptAttempts(userId, layoutHash, attemptedAt);
CREATE INDEX receiptAttempts_time ON receiptAttempts(attemptedAt);
