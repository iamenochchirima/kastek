INSERT INTO agents_platform.membership_read_epochs(organization_id,account_id,read_epoch_at)
SELECT organization_id,account_id,now() FROM agents_platform.memberships
ON CONFLICT DO NOTHING;

CREATE FUNCTION agents_platform.seed_membership_read_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO agents_platform.membership_read_epochs(organization_id,account_id,read_epoch_at)
  VALUES(NEW.organization_id,NEW.account_id,now()) ON CONFLICT DO NOTHING;
  RETURN NEW;
END; $$;
CREATE TRIGGER seed_membership_read_epoch AFTER INSERT ON agents_platform.memberships
 FOR EACH ROW EXECUTE FUNCTION agents_platform.seed_membership_read_epoch();
CREATE TRIGGER restore_membership_read_epoch AFTER UPDATE OF revoked_at ON agents_platform.memberships
 FOR EACH ROW WHEN (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL)
 EXECUTE FUNCTION agents_platform.seed_membership_read_epoch();
