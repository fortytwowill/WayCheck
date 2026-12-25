-- The app read every person's address across Companies. It now reads the current
-- Company's members and the people its records name.
ALTER POLICY "waycheck_app_read" ON "auth_user" TO waycheck_app USING (exists (select 1 from auth_member m where m.user_id = auth_user.id)
        or exists (select 1 from journey j where j.closed_by_user_id = auth_user.id)
        or exists (select 1 from arrival_extension e where e.requested_by_user_id = auth_user.id)
        or exists (select 1 from enrolment n where n.invited_by_user_id = auth_user.id));
--> statement-breakpoint
-- The one question the app must ask about somebody outside the Company: whether
-- an address it is about to approve already signs in to another one.
CREATE FUNCTION app.has_console_access_elsewhere(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (
    SELECT 1 FROM public.auth_user u JOIN public.auth_member m ON m.user_id = u.id
    WHERE lower(u.email) = lower(p_email)
      AND m.organization_id IS DISTINCT FROM app.current_company_id()::text
  ) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.has_console_access_elsewhere(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.has_console_access_elsewhere(text) TO "waycheck_app";
