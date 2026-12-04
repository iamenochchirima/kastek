ALTER TABLE agents_platform.accounts
  DROP CONSTRAINT IF EXISTS accounts_email_verified_source_check;

UPDATE agents_platform.accounts
  SET email_verified_source = 'ory'
  WHERE email_verified_source = 'keycloak';

ALTER TABLE agents_platform.accounts
  ADD CONSTRAINT accounts_email_verified_source_check
  CHECK (email_verified_source IS NULL OR email_verified_source IN ('ory'));
