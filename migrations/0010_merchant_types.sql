-- Historical assignments stay authoritative for their own Payee only.
ALTER TABLE payees ADD COLUMN ownerConfirmed INTEGER NOT NULL DEFAULT 0 CHECK(ownerConfirmed IN (0,1));
ALTER TABLE groupChangeBatches ADD COLUMN confirmedBefore TEXT NOT NULL DEFAULT '[]';
ALTER TABLE groupChangeBatches ADD COLUMN confirmedAfter TEXT NOT NULL DEFAULT '[]';

ALTER TABLE aiUsage ADD COLUMN priced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE aiUsage ADD COLUMN nanoUsd INTEGER NOT NULL DEFAULT 0;

CREATE TABLE merchantAccess (
  userId TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
) WITHOUT ROWID;

CREATE TABLE merchantTypes (
  userId TEXT NOT NULL,
  brand TEXT NOT NULL,
  version TEXT NOT NULL,
  kind TEXT,
  confidence REAL,
  token TEXT NOT NULL,
  retryAt INTEGER NOT NULL,
  PRIMARY KEY(userId,brand)
) WITHOUT ROWID;

-- A null brand is pending local screening. Queue messages contain only the Owner key.
CREATE TABLE merchantNames (
  userId TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT,
  due INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(userId,name)
) WITHOUT ROWID;
CREATE INDEX merchant_due ON merchantNames(userId,due) WHERE brand IS NULL;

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

CREATE TRIGGER merchant_ready AFTER UPDATE OF brand ON merchantNames
WHEN NEW.brand IS NOT NULL
BEGIN
  UPDATE ownerHomeState SET revision=revision+1 WHERE userId=NEW.userId;
END;

CREATE TRIGGER merchant_enable AFTER INSERT ON merchantAccess WHEN NEW.enabled=1
BEGIN
  INSERT INTO merchantNames(userId,name)
    SELECT userId,payeeKey FROM (SELECT userId,payeeKey FROM transactions
      WHERE userId=NEW.userId AND direction='debit' AND bankTransfer=0 AND incoming=0
      ORDER BY occurredAt DESC,_id DESC LIMIT 100)
    WHERE 1 ON CONFLICT DO NOTHING;
END;
