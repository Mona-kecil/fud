CREATE TABLE ownerGroupVersions (
  userId TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mcpGrants (
  userId TEXT NOT NULL,
  consentId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'revoked')),
  generation INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  PRIMARY KEY (userId, consentId)
);

CREATE TABLE groupChangeBatches (
  userId TEXT NOT NULL,
  id TEXT NOT NULL,
  consentId TEXT,
  grantGeneration INTEGER,
  expectedVersion INTEGER NOT NULL,
  changes TEXT NOT NULL CHECK (json_valid(changes)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'applying', 'applied')),
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  appliedVersion INTEGER,
  PRIMARY KEY (userId, id),
  FOREIGN KEY (userId, consentId) REFERENCES mcpGrants(userId, consentId)
);
CREATE INDEX groupChangeBatches_recent ON groupChangeBatches(userId, createdAt DESC, id);
CREATE INDEX transactions_mcp_page ON transactions(userId, occurredAt DESC, _id DESC);
