-- The previous Worker still reads this column. New inserts omit it.
CREATE TABLE ownerPreferencesNext (
  userId TEXT PRIMARY KEY,
  bigThresholdMinor INTEGER NOT NULL DEFAULT 80000000 CHECK (typeof(bigThresholdMinor) = 'integer' AND bigThresholdMinor > 0 AND bigThresholdMinor <= 9007199254740991),
  groups TEXT NOT NULL CHECK (json_valid(groups))
);
INSERT INTO ownerPreferencesNext (userId, bigThresholdMinor, groups)
SELECT userId, bigThresholdMinor, groups FROM ownerPreferences;
DROP TABLE ownerPreferences;
ALTER TABLE ownerPreferencesNext RENAME TO ownerPreferences;

ALTER TABLE mcpGrants ADD COLUMN allowRules INTEGER NOT NULL DEFAULT 0 CHECK (allowRules IN (0,1));

CREATE TABLE ownerSpendingRules (
  userId TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  rules TEXT NOT NULL CHECK (json_valid(rules)),
  consentId TEXT,
  createdAt INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('set', 'reset', 'undo')),
  PRIMARY KEY (userId, revision)
);

ALTER TABLE transactions ADD COLUMN bankTransfer INTEGER NOT NULL DEFAULT 0 CHECK (bankTransfer IN (0,1));
