ALTER TABLE transactions ADD COLUMN deletedAt INTEGER;
ALTER TABLE transactions ADD COLUMN deletedBy TEXT
  CHECK ((deletedBy IS NULL) = (deletedAt IS NULL) AND (deletedBy IS NULL OR deletedBy IN ('owner', 'mcp')));
ALTER TABLE transactions ADD COLUMN deletedConsentId TEXT;

-- Every read goes through this view. The base table keeps deleted rows so their
-- reference still conflicts with a later receipt of the same payment.
CREATE VIEW liveTransactions AS SELECT * FROM transactions WHERE deletedAt IS NULL;

DROP TRIGGER home_tx_insert;
DROP TRIGGER home_tx_delete;
DROP TRIGGER home_tx_update;
DROP TRIGGER home_payee_insert;
DROP TRIGGER home_payee_delete;
DROP TRIGGER home_payee_update;

CREATE TRIGGER home_tx_insert AFTER INSERT ON transactions
WHEN NEW.deletedAt IS NULL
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

-- A deleted row left the totals when it was marked. Removing it later changes nothing.
CREATE TRIGGER home_tx_delete AFTER DELETE ON transactions
WHEN OLD.deletedAt IS NULL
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

-- Marking a row subtracts it, clearing the mark adds it back, and an edit to a
-- deleted row moves nothing.
CREATE TRIGGER home_tx_update AFTER UPDATE ON transactions
WHEN OLD.deletedAt IS NULL OR NEW.deletedAt IS NULL
BEGIN
  UPDATE ownerDailySpending
    SET spentMinor = spentMinor -
    CASE WHEN OLD.currency = 'IDR' AND OLD.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = OLD.userId AND p.name = OLD.payeeKey AND p."group" = 'own')
    THEN CASE WHEN OLD.direction = 'debit' THEN OLD.amountMinor ELSE -OLD.amountMinor END ELSE 0 END,
    txCount = txCount - 1,
    nonIncomingCount = nonIncomingCount - CASE WHEN OLD.incoming = 0 THEN 1 ELSE 0 END
    WHERE OLD.deletedAt IS NULL AND userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch');
  DELETE FROM ownerDailySpending
    WHERE OLD.deletedAt IS NULL AND userId = OLD.userId AND date = date(CAST((OLD.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AND txCount <= 0;
  INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount)
    SELECT NEW.userId, date(CAST((NEW.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch'),
    CASE WHEN NEW.currency = 'IDR' AND NEW.incoming = 0
    AND NOT EXISTS (SELECT 1 FROM payees p WHERE p.userId = NEW.userId AND p.name = NEW.payeeKey AND p."group" = 'own')
    THEN CASE WHEN NEW.direction = 'debit' THEN NEW.amountMinor ELSE -NEW.amountMinor END ELSE 0 END, 1, CASE WHEN NEW.incoming = 0 THEN 1 ELSE 0 END
    WHERE NEW.deletedAt IS NULL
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
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM liveTransactions t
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
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM liveTransactions t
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
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM liveTransactions t
    WHERE OLD."group" = 'own' AND (NEW."group" <> 'own' OR OLD.userId <> NEW.userId OR OLD.name <> NEW.name) AND t.userId = OLD.userId AND t.payeeKey = OLD.name AND t.currency = 'IDR' AND t.incoming = 0
    GROUP BY d) AS delta
    WHERE ownerDailySpending.userId = OLD.userId AND ownerDailySpending.date = delta.d;
  UPDATE ownerDailySpending
    SET spentMinor = ownerDailySpending.spentMinor - delta.amount
    FROM (SELECT date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS d,
    SUM(CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END) AS amount FROM liveTransactions t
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
