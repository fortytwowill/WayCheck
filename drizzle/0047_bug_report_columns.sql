-- The app only files reports and counts them for the rate limit. The operator
-- reads them as the database owner.
REVOKE ALL ON "bug_report" FROM "waycheck_app";
--> statement-breakpoint
GRANT INSERT, SELECT ("id", "ip_address", "created_at") ON "bug_report" TO "waycheck_app";
