CREATE INDEX payees_own ON payees(userId, name) WHERE "group" = 'own';
