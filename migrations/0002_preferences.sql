CREATE TABLE IF NOT EXISTS ownerPreferences (
  userId TEXT PRIMARY KEY,
  bigThresholdMinor INTEGER NOT NULL CHECK (typeof(bigThresholdMinor) = 'integer' AND bigThresholdMinor > 0 AND bigThresholdMinor <= 9007199254740991),
  groups TEXT NOT NULL CHECK (json_valid(groups))
);
