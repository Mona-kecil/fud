CREATE TABLE ingestionSources (
  userId TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('voice', 'receipt_image', 'import', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('draft', 'committed', 'rejected')),
  consentId TEXT,
  grantGeneration INTEGER,
  r2Key TEXT,
  extraction TEXT NOT NULL CHECK (json_valid(extraction)),
  transactionId TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  PRIMARY KEY (userId, id),
  FOREIGN KEY (userId, consentId) REFERENCES mcpGrants(userId, consentId)
);
CREATE INDEX ingestionSources_recent ON ingestionSources(userId, status, createdAt DESC, id);

CREATE TABLE transactions_v2 (
  userId TEXT NOT NULL,
  _id TEXT NOT NULL,
  _creationTime INTEGER NOT NULL,
  emailId TEXT,
  sourceId TEXT,
  amountMinor INTEGER NOT NULL CHECK (amountMinor >= 0),
  currency TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  counterparty TEXT NOT NULL,
  payeeKey TEXT NOT NULL,
  occurredAt INTEGER NOT NULL,
  parserId TEXT NOT NULL,
  reference TEXT,
  bankTransfer INTEGER NOT NULL DEFAULT 0 CHECK (bankTransfer IN (0, 1)),
  receivedMoney INTEGER NOT NULL DEFAULT 0 CHECK (receivedMoney IN (0, 1) AND (receivedMoney = 0 OR direction = 'credit')),
  incoming INTEGER GENERATED ALWAYS AS (
    receivedMoney OR (parserId = 'bca-cash' AND direction = 'credit')
  ) VIRTUAL,
  PRIMARY KEY (userId, _id),
  UNIQUE (userId, reference),
  UNIQUE (userId, sourceId),
  CHECK ((emailId IS NOT NULL) != (sourceId IS NOT NULL)),
  FOREIGN KEY (userId, emailId) REFERENCES inboundEmails(userId, _id) ON DELETE CASCADE,
  FOREIGN KEY (userId, sourceId) REFERENCES ingestionSources(userId, id) ON DELETE CASCADE
);

INSERT INTO transactions_v2 (
  userId, _id, _creationTime, emailId, sourceId, amountMinor, currency, direction,
  counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney
)
SELECT
  userId, _id, _creationTime, emailId, NULL, amountMinor, currency, direction,
  counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney
FROM transactions;

-- Drop triggers referencing transactions before rebuilding the table.
DROP TRIGGER IF EXISTS home_payee_insert;
DROP TRIGGER IF EXISTS home_payee_delete;
DROP TRIGGER IF EXISTS home_payee_update;
DROP TRIGGER IF EXISTS home_email_before_delete;
DROP TRIGGER IF EXISTS merchant_access_change;
DROP TRIGGER IF EXISTS merchant_enable;

DROP TABLE transactions;
ALTER TABLE transactions_v2 RENAME TO transactions;

CREATE INDEX transactions_occurred ON transactions(userId, occurredAt DESC);
CREATE INDEX transactions_payee ON transactions(userId, payeeKey, occurredAt DESC);
CREATE INDEX transactions_mcp_page ON transactions(userId, occurredAt DESC, _id DESC);
CREATE INDEX transactions_transfer_check
  ON transactions(userId, occurredAt DESC, _id DESC)
  WHERE bankTransfer = 1 AND currency = 'IDR' AND direction = 'debit';
CREATE INDEX transactions_email ON transactions(userId, emailId);
CREATE INDEX transactions_soft_dedupe ON transactions(userId, currency, amountMinor, occurredAt DESC);

CREATE TRIGGER home_email_before_delete BEFORE DELETE ON inboundEmails
BEGIN
  DELETE FROM transactions
    WHERE userId = OLD.userId AND emailId = OLD._id;
END;

CREATE TRIGGER home_source_before_delete BEFORE DELETE ON ingestionSources
BEGIN
  DELETE FROM transactions
    WHERE userId = OLD.userId AND sourceId = OLD.id;
END;

CREATE TRIGGER home_tx_insert AFTER INSERT ON transactions
BEGIN
  INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount)
    VALUES (NEW.userId, date(CAST((NEW.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch'),
    CASE WHEN NEW.currency = 'IDR' AND NEW.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = NEW.userId AND p.name = NEW.payeeKey AND p."group" = 'own')
    THEN CASE WHEN NEW.direction = 'debit' THEN NEW.amountMinor ELSE -NEW.amountMinor END ELSE 0 END, 1, CASE WHEN NEW.incoming = 0 THEN 1 ELSE 0 END)
    ON CONFLICT (userId, date) DO UPDATE
    SET spentMinor = ownerDailySpending.spentMinor + excluded.spentMinor,
    txCount = ownerDailySpending.txCount + 1,
    nonIncomingCount = ownerDailySpending.nonIncomingCount + excluded.nonIncomingCount;
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_tx_delete AFTER DELETE ON transactions
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = spentMinor -
    CASE WHEN OLD.currency = 'IDR' AND OLD.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = OLD.userId AND p.name = OLD.payeeKey AND p."group" = 'own')
    THEN CASE WHEN OLD.direction = 'debit' THEN OLD.amountMinor ELSE -OLD.amountMinor END ELSE 0 END,
    txCount = txCount - 1,
    nonIncomingCount = nonIncomingCount - CASE WHEN OLD.incoming = 0 THEN 1 ELSE 0 END
    WHERE userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch');
  DELETE FROM ownerDailySpending
    WHERE userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AND txCount <= 0;
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_tx_update AFTER UPDATE ON transactions
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = spentMinor -
    CASE WHEN OLD.currency = 'IDR' AND OLD.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = OLD.userId AND p.name = OLD.payeeKey AND p."group" = 'own')
    THEN CASE WHEN OLD.direction = 'debit' THEN OLD.amountMinor ELSE -OLD.amountMinor END ELSE 0 END,
    txCount = txCount - 1,
    nonIncomingCount = nonIncomingCount - CASE WHEN OLD.incoming = 0 THEN 1 ELSE 0 END
    WHERE userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch');
  DELETE FROM ownerDailySpending
    WHERE userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AND txCount <= 0;
  INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount)
    VALUES (NEW.userId, date(CAST((NEW.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch'),
    CASE WHEN NEW.currency = 'IDR' AND NEW.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = NEW.userId AND p.name = NEW.payeeKey AND p."group" = 'own')
    THEN CASE WHEN NEW.direction = 'debit' THEN NEW.amountMinor ELSE -NEW.amountMinor END ELSE 0 END, 1, CASE WHEN NEW.incoming = 0 THEN 1 ELSE 0 END)
    ON CONFLICT (userId, date) DO UPDATE
    SET spentMinor = ownerDailySpending.spentMinor + excluded.spentMinor,
    txCount = ownerDailySpending.txCount + 1,
    nonIncomingCount = ownerDailySpending.nonIncomingCount + excluded.nonIncomingCount;
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
  INSERT INTO ownerHomeState (userId, revision)
    SELECT OLD.userId, 1 WHERE OLD.userId <> NEW.userId
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_payee_insert AFTER INSERT ON payees
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = ownerDailySpending.spentMinor - delta.amount
    FROM (SELECT date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS d,
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM transactions t
    WHERE NEW."group" = 'own' AND t.userId = NEW.userId AND t.payeeKey = NEW.name AND t.currency = 'IDR' AND t.incoming = 0
    GROUP BY d) AS delta
    WHERE ownerDailySpending.userId = NEW.userId AND ownerDailySpending.date = delta.d;
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_payee_delete AFTER DELETE ON payees
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = ownerDailySpending.spentMinor + delta.amount
    FROM (SELECT date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS d,
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM transactions t
    WHERE OLD."group" = 'own' AND t.userId = OLD.userId AND t.payeeKey = OLD.name AND t.currency = 'IDR' AND t.incoming = 0
    GROUP BY d) AS delta
    WHERE ownerDailySpending.userId = OLD.userId AND ownerDailySpending.date = delta.d;
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_payee_update AFTER UPDATE ON payees
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = ownerDailySpending.spentMinor + delta.amount
    FROM (SELECT date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS d,
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM transactions t
    WHERE OLD."group" = 'own' AND (NEW."group" <> 'own' OR OLD.userId <> NEW.userId OR OLD.name <> NEW.name) AND t.userId = OLD.userId AND t.payeeKey = OLD.name AND t.currency = 'IDR' AND t.incoming = 0
    GROUP BY d) AS delta
    WHERE ownerDailySpending.userId = OLD.userId AND ownerDailySpending.date = delta.d;
  UPDATE ownerDailySpending
    SET spentMinor = ownerDailySpending.spentMinor - delta.amount
    FROM (SELECT date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS d,
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM transactions t
    WHERE NEW."group" = 'own' AND (OLD."group" <> 'own' OR OLD.userId <> NEW.userId OR OLD.name <> NEW.name) AND t.userId = NEW.userId AND t.payeeKey = NEW.name AND t.currency = 'IDR' AND t.incoming = 0
    GROUP BY d) AS delta
    WHERE ownerDailySpending.userId = NEW.userId AND ownerDailySpending.date = delta.d;
  INSERT INTO ownerHomeState (userId, revision) SELECT NEW.userId, 1
    WHERE OLD."group" <> NEW."group" OR OLD.userId <> NEW.userId OR OLD.name <> NEW.name
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
  INSERT INTO ownerHomeState (userId, revision)
    SELECT OLD.userId, 1 WHERE OLD.userId <> NEW.userId
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER merchant_new AFTER INSERT ON transactions
WHEN NEW.direction='debit' AND NEW.bankTransfer=0 AND NEW.incoming=0
 AND EXISTS (SELECT 1 FROM merchantAccess WHERE userId=NEW.userId AND enabled=1)
BEGIN
  INSERT INTO merchantNames(userId,name) VALUES(NEW.userId,NEW.payeeKey) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER merchant_protected AFTER INSERT ON transactions
WHEN NEW.bankTransfer OR NEW.incoming
BEGIN
  DELETE FROM merchantNames WHERE userId=NEW.userId AND name=NEW.payeeKey;
END;

CREATE TRIGGER merchant_changed AFTER UPDATE OF bankTransfer,receivedMoney,payeeKey,direction,parserId ON transactions
BEGIN
  DELETE FROM merchantNames WHERE userId=OLD.userId AND name IN (OLD.payeeKey,NEW.payeeKey);
END;

CREATE TRIGGER merchant_removed AFTER DELETE ON transactions
WHEN NOT EXISTS (SELECT 1 FROM transactions WHERE userId=OLD.userId AND payeeKey=OLD.payeeKey)
BEGIN
  DELETE FROM merchantNames WHERE userId=OLD.userId AND name=OLD.payeeKey;
END;

CREATE TRIGGER merchant_access_change AFTER UPDATE OF generation ON merchantAccess
BEGIN
  DELETE FROM merchantNames WHERE userId=NEW.userId;
  DELETE FROM merchantTypes WHERE userId=NEW.userId AND NEW.enabled=0;
  UPDATE ownerHomeState SET revision=revision+1 WHERE userId=NEW.userId;
  INSERT INTO merchantNames(userId,name)
    SELECT userId,payeeKey FROM (SELECT userId,payeeKey FROM transactions
      WHERE userId=NEW.userId AND direction='debit' AND bankTransfer=0 AND incoming=0
      ORDER BY occurredAt DESC,_id DESC LIMIT 100)
    WHERE NEW.enabled=1 ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER merchant_enable AFTER INSERT ON merchantAccess WHEN NEW.enabled=1
BEGIN
  INSERT INTO merchantNames(userId,name)
    SELECT userId,payeeKey FROM (SELECT userId,payeeKey FROM transactions
      WHERE userId=NEW.userId AND direction='debit' AND bankTransfer=0 AND incoming=0
      ORDER BY occurredAt DESC,_id DESC LIMIT 100)
    WHERE 1 ON CONFLICT DO NOTHING;
END;
