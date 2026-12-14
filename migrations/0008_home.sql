CREATE TABLE ownerHomeState (
  userId TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE ownerDailySpending (
  userId TEXT NOT NULL,
  date TEXT NOT NULL,
  spentMinor INTEGER NOT NULL DEFAULT 0,
  txCount INTEGER NOT NULL DEFAULT 0,
  nonIncomingCount INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (userId, date)
) WITHOUT ROWID;

CREATE INDEX transactions_transfer_check
  ON transactions(userId, occurredAt DESC, _id DESC)
  WHERE bankTransfer = 1 AND currency = 'IDR' AND direction = 'debit';

CREATE INDEX transactions_email ON transactions(userId, emailId);

INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount)
SELECT
  t.userId,
  date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS date,
  SUM(
    CASE
      WHEN t.currency = 'IDR' AND t.incoming = 0 AND COALESCE(p."group", '') <> 'own'
      THEN CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END
      ELSE 0
    END
  ) AS spentMinor,
  COUNT(*) AS txCount,
  SUM(CASE WHEN t.incoming = 0 THEN 1 ELSE 0 END) AS nonIncomingCount
FROM transactions t
LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
GROUP BY t.userId, date;

INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM transactions;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM inboundEmails;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM payees;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM ownerPreferences;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM ownerSpendingRules;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM gmailConnections;
INSERT OR IGNORE INTO ownerHomeState (userId, revision) SELECT DISTINCT userId, 1 FROM grabReceipts;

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

CREATE TRIGGER home_rules_insert AFTER INSERT ON ownerSpendingRules
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_rules_update AFTER UPDATE ON ownerSpendingRules
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_rules_delete AFTER DELETE ON ownerSpendingRules
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_prefs_insert AFTER INSERT ON ownerPreferences
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_prefs_update AFTER UPDATE ON ownerPreferences
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_prefs_delete AFTER DELETE ON ownerPreferences
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_email_before_delete BEFORE DELETE ON inboundEmails
BEGIN
  DELETE FROM transactions
    WHERE userId = OLD.userId AND emailId = OLD._id;
END;

CREATE TRIGGER home_email_insert AFTER INSERT ON inboundEmails
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_email_update AFTER UPDATE OF receivedAt, parse, mailbox ON inboundEmails
WHEN OLD.receivedAt IS NOT NEW.receivedAt OR OLD.parse IS NOT NEW.parse OR OLD.mailbox IS NOT NEW.mailbox
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_email_delete AFTER DELETE ON inboundEmails
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_grab_insert AFTER INSERT ON grabReceipts
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_grab_update AFTER UPDATE ON grabReceipts
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_grab_delete AFTER DELETE ON grabReceipts
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_gmail_insert AFTER INSERT ON gmailConnections
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_gmail_update AFTER UPDATE OF id, emailAddress, consentFrom ON gmailConnections
WHEN OLD.id IS NOT NEW.id OR OLD.emailAddress IS NOT NEW.emailAddress OR OLD.consentFrom IS NOT NEW.consentFrom
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (NEW.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER home_gmail_delete AFTER DELETE ON gmailConnections
BEGIN
  INSERT INTO ownerHomeState (userId, revision) VALUES (OLD.userId, 1)
    ON CONFLICT (userId) DO UPDATE SET revision = revision + 1;
END;
