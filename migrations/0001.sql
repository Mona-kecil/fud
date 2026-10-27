CREATE TABLE inboundEmails (
  userId TEXT NOT NULL,
  _id TEXT NOT NULL,
  _creationTime INTEGER NOT NULL,
  gmailMessageId TEXT NOT NULL,
  mailbox TEXT NOT NULL,
  "from" TEXT NOT NULL,
  subject TEXT NOT NULL,
  receivedAt INTEGER NOT NULL,
  parse TEXT NOT NULL CHECK (json_valid(parse)),
  PRIMARY KEY (userId, _id),
  UNIQUE (userId, mailbox, gmailMessageId)
);
CREATE INDEX inboundEmails_received ON inboundEmails(userId, receivedAt DESC);

CREATE TABLE transactions (
  userId TEXT NOT NULL,
  _id TEXT NOT NULL,
  _creationTime INTEGER NOT NULL,
  emailId TEXT NOT NULL,
  amountMinor INTEGER NOT NULL CHECK (amountMinor >= 0),
  currency TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  counterparty TEXT NOT NULL,
  payeeKey TEXT NOT NULL,
  occurredAt INTEGER NOT NULL,
  parserId TEXT NOT NULL,
  reference TEXT,
  PRIMARY KEY (userId, _id),
  UNIQUE (userId, reference),
  FOREIGN KEY (userId, emailId) REFERENCES inboundEmails(userId, _id) ON DELETE CASCADE
);
CREATE INDEX transactions_occurred ON transactions(userId, occurredAt DESC);
CREATE INDEX transactions_payee ON transactions(userId, payeeKey, occurredAt DESC);

CREATE TABLE grabReceipts (
  userId TEXT NOT NULL,
  _id TEXT NOT NULL,
  emailId TEXT NOT NULL,
  bookingCode TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ride', 'tip')),
  amountMinor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  "from" TEXT NOT NULL,
  "to" TEXT NOT NULL,
  PRIMARY KEY (userId, _id),
  UNIQUE (userId, emailId),
  FOREIGN KEY (userId, emailId) REFERENCES inboundEmails(userId, _id) ON DELETE CASCADE
);
CREATE INDEX grabReceipts_booking ON grabReceipts(userId, bookingCode);

CREATE TABLE payees (
  userId TEXT NOT NULL,
  name TEXT NOT NULL,
  "group" TEXT NOT NULL,
  PRIMARY KEY (userId, name)
);
CREATE TABLE repeatingPaymentEnds (
  userId TEXT NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  lastPaidAt INTEGER NOT NULL,
  PRIMARY KEY (userId, name, currency)
);
CREATE TABLE pushSubscriptions (
  userId TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  PRIMARY KEY (userId, endpoint)
);
CREATE TABLE monthAlerts (
  userId TEXT NOT NULL,
  month TEXT NOT NULL,
  sentAt INTEGER NOT NULL,
  payload TEXT,
  PRIMARY KEY (userId, month)
);

CREATE TABLE gmailConnections (
  userId TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  emailAddress TEXT NOT NULL,
  sources TEXT NOT NULL CHECK (json_valid(sources)),
  days INTEGER NOT NULL,
  consentFrom INTEGER NOT NULL,
  tokens TEXT NOT NULL,
  syncedThrough INTEGER NOT NULL,
  lastImportedAt INTEGER,
  lastError TEXT,
  runId TEXT,
  runFrom INTEGER,
  runThrough INTEGER,
  pageToken TEXT,
  leaseToken TEXT,
  leaseUntil INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE gmailStates (
  stateHash TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  sessionHash TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  encryptedVerifier TEXT NOT NULL,
  sources TEXT NOT NULL CHECK (json_valid(sources)),
  days INTEGER NOT NULL,
  consumedAt INTEGER
);
CREATE INDEX gmailStates_expiry ON gmailStates(expiresAt);
