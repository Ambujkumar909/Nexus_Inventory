-- Employees sign in with a password (Argon2id), set first by a Root and then by
-- the employee. Staff who are also in the directory use their staff password,
-- so this stays empty for them. The audit log already leaves password_hash out.
ALTER TABLE employees ADD COLUMN password_hash text;
