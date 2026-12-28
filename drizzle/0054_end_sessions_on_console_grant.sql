-- Removing Console access leaves the person's sessions, so access given again to
-- the same address, by any Company, must not open to a browser signed in before.
CREATE OR REPLACE FUNCTION app.grant_console_access(p_email text, p_name text, p_role text, p_now timestamptz)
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
    -- FOUND is false for somebody who was a member already: they stay signed in.
    IF FOUND THEN
      DELETE FROM public.auth_session s WHERE s.user_id = uid;
    END IF;
  END $$;
