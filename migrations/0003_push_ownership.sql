-- Conflicted endpoints have no known consenting Owner and must be enabled again.
DELETE FROM pushSubscriptions WHERE endpoint IN (
  SELECT endpoint FROM pushSubscriptions GROUP BY endpoint HAVING COUNT(*) > 1
);
CREATE UNIQUE INDEX pushSubscriptions_endpoint ON pushSubscriptions(endpoint);
