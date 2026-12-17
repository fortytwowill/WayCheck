CREATE OR REPLACE FUNCTION app.company_id_for_sms_number(p_sms text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT c.id FROM public.company c WHERE c.sms_number = p_sms $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_enrolment_token_hash(p_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT e.company_id FROM public.enrolment e WHERE e.token_hash = p_hash $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_message(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT m.company_id FROM public.message_log m WHERE m.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_provider_sid(p_sid text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT m.company_id FROM public.message_log m WHERE m.provider_sid = p_sid LIMIT 1 $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_journey(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT j.company_id FROM public.journey j WHERE j.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_check_in(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT j.company_id FROM public.check_in c JOIN public.journey j ON j.id = c.journey_id WHERE c.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_approval(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT a.company_id FROM public.approval a WHERE a.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_monitor_alert(p_id integer) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT a.company_id FROM public.monitor_alert a WHERE a.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_id_for_person(p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT p.company_id FROM public.person p WHERE p.id = p_id $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.company_ids() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT c.id FROM public.company c ORDER BY c.created_at $$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.company_id_for_sms_number(text),
  app.company_id_for_enrolment_token_hash(text),
  app.company_id_for_message(uuid),
  app.company_id_for_provider_sid(text),
  app.company_id_for_journey(uuid),
  app.company_id_for_check_in(uuid),
  app.company_id_for_approval(uuid),
  app.company_id_for_monitor_alert(integer),
  app.company_id_for_person(uuid),
  app.company_ids()
TO "waycheck_app";--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'pgboss') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA pgboss TO "waycheck_app"';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO "waycheck_app"';
    EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA pgboss TO "waycheck_app"';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "waycheck_app"';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss GRANT USAGE, SELECT ON SEQUENCES TO "waycheck_app"';
  END IF;
END $$;
