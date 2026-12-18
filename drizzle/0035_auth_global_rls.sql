ALTER TABLE "auth_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_invitation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_organization" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_user" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_verification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bug_report" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "heartbeat" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tz_baseline" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "auth_account" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "company_isolation" ON "auth_invitation" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (organization_id = app.current_company_id()::text) WITH CHECK (organization_id = app.current_company_id()::text);--> statement-breakpoint
CREATE POLICY "company_isolation" ON "auth_member" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (organization_id = app.current_company_id()::text) WITH CHECK (organization_id = app.current_company_id()::text);--> statement-breakpoint
CREATE POLICY "company_isolation" ON "auth_organization" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (id = app.current_company_id()::text) WITH CHECK (id = app.current_company_id()::text);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "auth_session" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "auth_user" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "auth_verification" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "bug_report" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "heartbeat" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "outage" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "platform_setting" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "waycheck_app_access" ON "tz_baseline" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (true) WITH CHECK (true);