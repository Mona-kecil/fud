CREATE TABLE ownerAnalytics (
  ownerId TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  PRIMARY KEY (ownerId)
) STRICT;

-- The last change the V1 migration wrote for an Owner. A later change was made in V2.
CREATE TABLE migratedOwners (
  ownerId TEXT NOT NULL,
  head INTEGER NOT NULL,
  -- The mailbox it wrote, so one that V2 disconnected stays gone.
  connectionId TEXT,
  PRIMARY KEY (ownerId)
) STRICT;
