CREATE TABLE changes (
  ownerId TEXT NOT NULL,
  seq INTEGER NOT NULL,
  actor TEXT NOT NULL,
  at INTEGER NOT NULL,
  undoes INTEGER,
  PRIMARY KEY (ownerId, seq)
) STRICT;

-- The only foreign key. A dead guard inserts no change, so a failure here means exactly that.
CREATE TABLE changeEntries (
  ownerId TEXT NOT NULL,
  seq INTEGER NOT NULL,
  n INTEGER NOT NULL,
  entity TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "before" TEXT,
  "after" TEXT NOT NULL,
  PRIMARY KEY (ownerId, seq, n),
  FOREIGN KEY (ownerId, seq) REFERENCES changes (ownerId, seq)
) STRICT;
CREATE INDEX changeEntries_row ON changeEntries (ownerId, entity, "key", seq);

CREATE TABLE sources (
  ownerId TEXT NOT NULL,
  id TEXT NOT NULL,
  source TEXT NOT NULL,
  extraction TEXT,
  createdAt INTEGER NOT NULL,
  mailbox TEXT GENERATED ALWAYS AS (source ->> 'mailbox') VIRTUAL,
  messageId TEXT GENERATED ALWAYS AS (source ->> 'messageId') VIRTUAL,
  PRIMARY KEY (ownerId, id)
) STRICT;
CREATE UNIQUE INDEX sources_message ON sources (ownerId, mailbox, messageId) WHERE messageId IS NOT NULL;

CREATE TABLE transactions (
  ownerId TEXT NOT NULL,
  id TEXT NOT NULL,
  sourceId TEXT NOT NULL,
  itemIndex INTEGER NOT NULL,
  alsoSourceIds TEXT NOT NULL CHECK (json_valid(alsoSourceIds)),
  status TEXT NOT NULL,
  pendingReason TEXT,
  occurredAt INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  idr TEXT,
  direction TEXT NOT NULL,
  payeeKey TEXT NOT NULL,
  counterparty TEXT NOT NULL,
  accountId TEXT,
  categoryOverrideId TEXT,
  reference TEXT,
  bankTransfer INTEGER NOT NULL,
  note TEXT,
  deletedAt INTEGER,
  PRIMARY KEY (ownerId, id)
) STRICT;
CREATE INDEX transactions_occurred ON transactions (ownerId, occurredAt, id);
CREATE INDEX transactions_payee ON transactions (ownerId, payeeKey, occurredAt);
CREATE INDEX transactions_status ON transactions (ownerId, status, occurredAt, id);
CREATE INDEX transactions_reference ON transactions (ownerId, reference) WHERE reference IS NOT NULL;
-- Cron asks which Owners wait for a rate.
CREATE INDEX transactions_fx ON transactions (ownerId) WHERE pendingReason = 'fx' AND deletedAt IS NULL;

CREATE TABLE categories (
  ownerId TEXT NOT NULL,
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  taxKind TEXT,
  inRepeatingPayments INTEGER NOT NULL,
  archivedAt INTEGER,
  PRIMARY KEY (ownerId, id)
) STRICT;

CREATE TABLE accounts (
  ownerId TEXT NOT NULL,
  id TEXT NOT NULL,
  institutionText TEXT NOT NULL,
  last4 TEXT,
  label TEXT NOT NULL,
  archivedAt INTEGER,
  PRIMARY KEY (ownerId, id)
) STRICT;

CREATE TABLE payees (
  ownerId TEXT NOT NULL,
  "key" TEXT NOT NULL,
  categoryId TEXT,
  suggestedCategoryId TEXT,
  PRIMARY KEY (ownerId, "key")
) STRICT;

CREATE TABLE balances (
  ownerId TEXT NOT NULL,
  accountId TEXT NOT NULL,
  year INTEGER NOT NULL,
  amount INTEGER,
  PRIMARY KEY (ownerId, accountId, year)
) STRICT;

CREATE TABLE dismissals (
  ownerId TEXT NOT NULL,
  payeeKey TEXT NOT NULL,
  currency TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount INTEGER NOT NULL,
  endedAt INTEGER,
  PRIMARY KEY (ownerId, payeeKey, currency, direction, amount)
) STRICT;

CREATE TABLE taxYears (
  ownerId TEXT NOT NULL,
  year INTEGER NOT NULL,
  lockedAt INTEGER,
  PRIMARY KEY (ownerId, year)
) STRICT;

CREATE TABLE settings (
  ownerId TEXT NOT NULL,
  zone TEXT NOT NULL,
  transferCheckMinIdr INTEGER NOT NULL,
  ownerNames TEXT NOT NULL CHECK (json_valid(ownerNames)),
  senders TEXT NOT NULL CHECK (json_valid(senders)),
  PRIMARY KEY (ownerId)
) STRICT;

CREATE TABLE gmailConnections (
  ownerId TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  emailAddress TEXT NOT NULL,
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
  leaseUntil INTEGER NOT NULL DEFAULT 0,
  -- Mailbox runs. See core/mailboxes.ts.
  runSenders TEXT CHECK (json_valid(runSenders)),
  pass INTEGER NOT NULL DEFAULT 0,
  found INTEGER NOT NULL DEFAULT 0 CHECK (found IN (0, 1)),
  currentId TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  retryAt INTEGER NOT NULL DEFAULT 0,
  readSenders TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(readSenders)),
  lookedBackAt INTEGER NOT NULL DEFAULT 0,
  -- 1 while the row is as the V1 migration left it. A rerun refuses once it is not.
  migrated INTEGER NOT NULL DEFAULT 0 CHECK (migrated IN (0, 1)),
  PRIMARY KEY (ownerId)
) STRICT;

-- Mail a run is done with that has no source. Ids and reasons only: no subject, address or
-- content. `refused` failed the sender check. `passed` is gone or no sender's, for one run.
-- The rest were set aside and are tried again at `nextTryAt`, or wait for the Owner.
CREATE TABLE mailSkips (
  ownerId TEXT NOT NULL,
  connectionId TEXT NOT NULL,
  messageId TEXT NOT NULL,
  reason TEXT NOT NULL CHECK
    (reason IN ('refused', 'passed', 'headers', 'body', 'model', 'store', 'killed')),
  domain TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  nextTryAt INTEGER,
  at INTEGER NOT NULL,
  runId TEXT,
  PRIMARY KEY (ownerId, connectionId, messageId)
) STRICT;

CREATE INDEX mailSkips_due ON mailSkips (ownerId, connectionId, nextTryAt)
  WHERE nextTryAt IS NOT NULL;

-- A disconnect takes the rows with it, and so does a connection that replaces another.
CREATE TRIGGER mailSkips_disconnected AFTER DELETE ON gmailConnections
BEGIN
  DELETE FROM mailSkips WHERE ownerId = OLD.ownerId;
END;

CREATE TRIGGER mailSkips_replaced AFTER UPDATE OF id ON gmailConnections WHEN NEW.id <> OLD.id
BEGIN
  DELETE FROM mailSkips WHERE ownerId = OLD.ownerId;
END;

CREATE TABLE mcpGrants (
  ownerId TEXT NOT NULL,
  consentId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'revoked')),
  generation INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  allowRules INTEGER NOT NULL DEFAULT 0 CHECK (allowRules IN (0, 1)),
  PRIMARY KEY (ownerId, consentId)
) STRICT;

-- Public market rates by currency and asked date, so no Owner.
CREATE TABLE rates (
  currency TEXT NOT NULL,
  date TEXT NOT NULL,
  rate TEXT NOT NULL,
  rateDate TEXT NOT NULL,
  PRIMARY KEY (currency, date)
) STRICT;

-- Currencies the rate service does not quote, and when it last said so.
CREATE TABLE unservedCurrencies (
  currency TEXT PRIMARY KEY,
  at INTEGER NOT NULL
) STRICT;
