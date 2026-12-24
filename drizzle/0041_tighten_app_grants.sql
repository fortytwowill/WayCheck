REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO "waycheck_app";
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "arrival_extension" FROM "waycheck_app";
--> statement-breakpoint
REVOKE DELETE ON "message_log", "source_check", "outage", "incident" FROM "waycheck_app";
