-- DELETE came with the retention purge (0048); nothing younger than 30 days.
CREATE POLICY "bug_report_delete_floor" ON "bug_report" AS RESTRICTIVE FOR DELETE TO "waycheck_app" USING (created_at < now() - interval '30 days');
