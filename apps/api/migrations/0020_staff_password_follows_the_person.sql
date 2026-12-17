-- Staff who are in the employee directory have one password, kept on their staff
-- account and used for the employee portal too. Two things must follow it there,
-- whichever path changes the staff account (the app, a CLI, a password reset):
--
-- 1. When the staff password changes, or the account is suspended, employee-portal
--    sign-ins made with the old password end.
-- 2. When an approved staff account is removed, its password goes back to the
--    person's directory entry, so they can still sign in as an employee. An account
--    that was never approved (a public sign-up) may hold a password someone else
--    chose, so it is not handed on.

CREATE FUNCTION nexus_staff_password_follows() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.password_hash IS DISTINCT FROM OLD.password_hash OR (OLD.is_approved AND NOT NEW.is_approved) THEN
      DELETE FROM employee_sessions
       WHERE employee_id IN (SELECT id FROM employees WHERE email = OLD.email OR email = NEW.email);
    END IF;
    RETURN NEW;
  END IF;
  -- DELETE
  IF OLD.is_approved THEN
    UPDATE employees SET password_hash = OLD.password_hash
     WHERE email = OLD.email AND password_hash IS NULL;
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER users_password_follows_update AFTER UPDATE OF password_hash, is_approved ON users
  FOR EACH ROW EXECUTE FUNCTION nexus_staff_password_follows();
CREATE TRIGGER users_password_follows_delete AFTER DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION nexus_staff_password_follows();
