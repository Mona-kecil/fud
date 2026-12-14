ALTER TABLE transactions ADD COLUMN receivedMoney INTEGER NOT NULL DEFAULT 0 CHECK (receivedMoney IN (0,1) AND (receivedMoney = 0 OR direction = 'credit'));

-- Old Workers and legacy imports record cash deposits without a flag, including during rollout.
ALTER TABLE transactions ADD COLUMN incoming INTEGER GENERATED ALWAYS AS (
  receivedMoney OR (parserId = 'bca-cash' AND direction = 'credit')
) VIRTUAL;
