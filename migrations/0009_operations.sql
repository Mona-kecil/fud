CREATE TABLE aiUsage (
  userId TEXT NOT NULL,
  day TEXT NOT NULL,
  feature TEXT NOT NULL CHECK (feature IN ('ask','category','receipt')),
  calls INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  measured INTEGER NOT NULL DEFAULT 0,
  prompt INTEGER NOT NULL DEFAULT 0,
  completion INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0,
  cacheMeasured INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (userId, day, feature)
) WITHOUT ROWID;
CREATE INDEX usageByDay ON aiUsage(day);

CREATE TABLE apiMetrics (
  hour INTEGER NOT NULL,
  endpoint TEXT NOT NULL,
  samples INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  rowsRead INTEGER NOT NULL,
  rowsWritten INTEGER NOT NULL,
  queries INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  latency TEXT NOT NULL CHECK (json_valid(latency)),
  sizes TEXT NOT NULL CHECK (json_valid(sizes)),
  PRIMARY KEY (hour, endpoint)
) WITHOUT ROWID;

ALTER TABLE ownerHomeState ADD COLUMN checkedAt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ownerHomeState ADD COLUMN checkedDay TEXT;
CREATE INDEX homeCheckDue ON ownerHomeState(checkedAt);

CREATE TABLE homeChecks (
  hour INTEGER PRIMARY KEY,
  checks INTEGER NOT NULL,
  repairs INTEGER NOT NULL
);
