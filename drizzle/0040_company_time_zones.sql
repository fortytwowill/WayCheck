CREATE FUNCTION app.company_time_zones() RETURNS SETOF text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT DISTINCT c.time_zone FROM public.company c ORDER BY 1 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.company_time_zones() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.company_time_zones() TO "waycheck_app";
