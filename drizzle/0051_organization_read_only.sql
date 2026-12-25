-- Deleting an organization cascades into auth_member, past the policy that keeps
-- Admin memberships: a cascade ignores Row-Level Security. No app code writes
-- this table.
REVOKE INSERT, UPDATE, DELETE ON "auth_organization" FROM "waycheck_app";
