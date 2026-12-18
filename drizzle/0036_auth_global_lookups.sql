CREATE OR REPLACE FUNCTION app.console_membership_for_user(p_user_id text)
RETURNS TABLE(organization_id text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT m.organization_id, m.role
  FROM public.auth_member m
  WHERE m.user_id = p_user_id
  ORDER BY m.created_at
  LIMIT 1
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.admin_emails()
RETURNS TABLE(email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT lower(u.email) AS email
  FROM public.auth_member m
  JOIN public.auth_user u ON u.id = m.user_id
  WHERE m.role = 'admin'
  ORDER BY 1
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.console_membership_for_user(text),
  app.admin_emails()
TO "waycheck_app";
