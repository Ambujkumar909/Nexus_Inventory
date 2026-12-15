-- The Super Admin: the platform owner. There is at most one, made only by the
-- seed-super-admin command. It has every Root power. No Root or Admin can
-- change, suspend, remove or promote anyone to it, and it is left out of what
-- Roots and Admins see (users list, activity log, email list, timelines).
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('ADMIN', 'ROOT', 'SUPER_ADMIN'));
ALTER TABLE users ADD CONSTRAINT users_super_admin_approved CHECK (role <> 'SUPER_ADMIN' OR is_approved);
CREATE UNIQUE INDEX users_one_super_admin ON users (role) WHERE role = 'SUPER_ADMIN';

-- Only the setup command sets nexus.super_admin_setup (inside its own
-- transaction). Any other insert, change or delete that touches the Super
-- Admin's role, approval, email or existence is refused.
CREATE FUNCTION nexus_super_admin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('nexus.super_admin_setup', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.role = 'SUPER_ADMIN'
     OR TG_OP = 'DELETE' AND OLD.role = 'SUPER_ADMIN'
     OR TG_OP = 'UPDATE' AND (
          (OLD.role = 'SUPER_ADMIN') <> (NEW.role = 'SUPER_ADMIN')
          OR OLD.role = 'SUPER_ADMIN' AND (NEW.is_approved IS DISTINCT FROM OLD.is_approved OR NEW.email IS DISTINCT FROM OLD.email))
  THEN
    RAISE EXCEPTION 'The Super Admin account can only be changed by the setup command'
      USING ERRCODE = 'NX003', HINT = 'super_admin';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER users_super_admin_guard BEFORE INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION nexus_super_admin_guard();
