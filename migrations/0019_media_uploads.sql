CREATE TABLE mediaUploads (
  tokenHash TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  consentId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  generation INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  usedAt INTEGER
) WITHOUT ROWID;

CREATE INDEX mediaUploads_expires ON mediaUploads(expiresAt);
