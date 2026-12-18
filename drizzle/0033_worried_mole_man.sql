CREATE ROLE "waycheck_app" WITH NOINHERIT;--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.current_company_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.company_id', true), '')::uuid
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public, app TO "waycheck_app";--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.current_company_id() TO "waycheck_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "waycheck_app";--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "waycheck_app";--> statement-breakpoint
GRANT "waycheck_app" TO CURRENT_USER;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "waycheck_app";--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "waycheck_app";--> statement-breakpoint
ALTER TABLE "approval" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "arrival_extension" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_in" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "company" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "company_credential" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "declared_condition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "enrolment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fallback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "incident" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journey" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "messaging_health" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "monitor_alert" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "person" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "source_check" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "company_isolation" ON "approval" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "journey_company_isolation" ON "arrival_extension" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id())) WITH CHECK (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id()));--> statement-breakpoint
CREATE POLICY "journey_company_isolation" ON "check_in" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id())) WITH CHECK (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id()));--> statement-breakpoint
CREATE POLICY "company_isolation" ON "company" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (id = app.current_company_id()) WITH CHECK (id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "company_credential" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "journey_company_isolation" ON "declared_condition" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id())) WITH CHECK (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id()));--> statement-breakpoint
CREATE POLICY "company_isolation" ON "enrolment" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "fallback" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "incident" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "journey" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "message_log" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "messaging_health" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "monitor_alert" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "person" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "journey_company_isolation" ON "source_check" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id())) WITH CHECK (exists (select 1 from journey j where j.id = journey_id and j.company_id = app.current_company_id()));