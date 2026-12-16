CREATE TABLE reportSchedules (
  userId TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('weekly', 'biweekly', 'monthly')),
  consentId TEXT NOT NULL,
  clientId TEXT NOT NULL,
  grantGeneration INTEGER NOT NULL,
  lastSentThrough TEXT,
  queuedThrough TEXT,
  queuedAt INTEGER,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY (userId, period)
);
