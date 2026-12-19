-- No row means analytics are on. The Owner turns them off in Pengaturan.
CREATE TABLE ownerAnalytics (
  userId TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
) WITHOUT ROWID;
