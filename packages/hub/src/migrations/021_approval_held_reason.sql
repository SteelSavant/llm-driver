-- Why an approval was held for a human (policy/risk explanation); NULL for older rows.
ALTER TABLE approval_requests ADD COLUMN held_reason TEXT;
