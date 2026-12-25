-- Sign-in gets its own login, so SQL run as the app role can neither read a
-- session or a sign-in link nor forge one. `scripts/migrate.ts` sets the password.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'waycheck_auth') THEN
    CREATE ROLE "waycheck_auth" NOINHERIT;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "waycheck_auth";
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth_user", "auth_session", "auth_account", "auth_verification" TO "waycheck_auth";
--> statement-breakpoint
DROP POLICY "waycheck_app_access" ON "auth_account" CASCADE;
--> statement-breakpoint
DROP POLICY "waycheck_app_access" ON "auth_session" CASCADE;
--> statement-breakpoint
DROP POLICY "waycheck_app_access" ON "auth_user" CASCADE;
--> statement-breakpoint
DROP POLICY "waycheck_app_access" ON "auth_verification" CASCADE;
--> statement-breakpoint
CREATE POLICY "waycheck_auth_access" ON "auth_account" AS PERMISSIVE FOR ALL TO "waycheck_auth" USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "no_admin_delete" ON "auth_member" AS RESTRICTIVE FOR DELETE TO "waycheck_app" USING (role <> 'admin');
--> statement-breakpoint
CREATE POLICY "waycheck_auth_access" ON "auth_session" AS PERMISSIVE FOR ALL TO "waycheck_auth" USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "waycheck_auth_access" ON "auth_user" AS PERMISSIVE FOR ALL TO "waycheck_auth" USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "waycheck_app_read" ON "auth_user" AS PERMISSIVE FOR SELECT TO "waycheck_app" USING (true);
--> statement-breakpoint
CREATE POLICY "waycheck_auth_access" ON "auth_verification" AS PERMISSIVE FOR ALL TO "waycheck_auth" USING (true) WITH CHECK (true);
--> statement-breakpoint
REVOKE ALL ON "auth_user", "auth_session", "auth_account", "auth_verification" FROM "waycheck_app";
--> statement-breakpoint
GRANT SELECT (id, name, email) ON "auth_user" TO "waycheck_app";
--> statement-breakpoint
REVOKE INSERT, UPDATE ON "auth_member" FROM "waycheck_app";
--> statement-breakpoint
CREATE FUNCTION app.session_by_token_hash(p_hash text)
  RETURNS TABLE (user_id text, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT s.user_id, s.expires_at FROM public.auth_session s WHERE s.token = p_hash $$;
--> statement-breakpoint
-- The one way the app gives a Monitor or Approver a Console login, always in the
-- current Company. It cannot make an Admin or a session.
CREATE FUNCTION app.grant_console_access(p_email text, p_name text, p_role text, p_now timestamptz)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE uid text;
  BEGIN
    IF p_role NOT IN ('monitor', 'approver') OR app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'grant_console_access: not allowed' USING errcode = 'insufficient_privilege';
    END IF;
    INSERT INTO public.auth_user (id, name, email, email_verified, created_at, updated_at)
      VALUES (gen_random_uuid()::text, p_name, lower(p_email), false, p_now, p_now)
      ON CONFLICT (email) DO NOTHING;
    SELECT u.id INTO uid FROM public.auth_user u WHERE lower(u.email) = lower(p_email) LIMIT 1;
    INSERT INTO public.auth_member (id, organization_id, user_id, role, created_at)
      VALUES (gen_random_uuid()::text, app.current_company_id()::text, uid, p_role, p_now)
      ON CONFLICT (organization_id, user_id) DO NOTHING;
  END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.session_by_token_hash(text), app.grant_console_access(text, text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.session_by_token_hash(text), app.grant_console_access(text, text, text, timestamptz) TO "waycheck_app";
