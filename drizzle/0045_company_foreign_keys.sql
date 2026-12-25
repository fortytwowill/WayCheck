-- A foreign key check ignores Row-Level Security, so each key now carries the
-- Company: a row cannot point at another Company's person, Journey or alert.
-- A row that already does stops this migration, changing nothing.
ALTER TABLE "arrival_extension" ADD CONSTRAINT "arrival_extension_id_journey_uniq" UNIQUE("id","journey_id");
--> statement-breakpoint
ALTER TABLE "journey" ADD CONSTRAINT "journey_id_company_uniq" UNIQUE("id","company_id");
--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_id_company_uniq" UNIQUE("id","company_id");
--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_id_company_uniq" UNIQUE("id","company_id");
--> statement-breakpoint
ALTER TABLE "approval" DROP CONSTRAINT "approval_journey_id_journey_id_fk";
--> statement-breakpoint
ALTER TABLE "approval" DROP CONSTRAINT "approval_arrival_extension_id_arrival_extension_id_fk";
--> statement-breakpoint
ALTER TABLE "approval" DROP CONSTRAINT "approval_asked_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "approval" DROP CONSTRAINT "approval_decided_by_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "enrolment" DROP CONSTRAINT "enrolment_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "fallback" DROP CONSTRAINT "fallback_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "incident" DROP CONSTRAINT "incident_journey_id_journey_id_fk";
--> statement-breakpoint
ALTER TABLE "journey" DROP CONSTRAINT "journey_traveller_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "journey" DROP CONSTRAINT "journey_monitor_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "message_log" DROP CONSTRAINT "message_log_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "message_log" DROP CONSTRAINT "message_log_journey_id_journey_id_fk";
--> statement-breakpoint
ALTER TABLE "message_log" DROP CONSTRAINT "message_log_monitor_alert_id_monitor_alert_id_fk";
--> statement-breakpoint
ALTER TABLE "monitor_alert" DROP CONSTRAINT "monitor_alert_journey_id_journey_id_fk";
--> statement-breakpoint
ALTER TABLE "monitor_alert" DROP CONSTRAINT "monitor_alert_acknowledged_by_person_id_person_id_fk";
--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_journey_id_company_fk" FOREIGN KEY ("journey_id","company_id") REFERENCES "public"."journey"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_arrival_extension_id_journey_fk" FOREIGN KEY ("arrival_extension_id","journey_id") REFERENCES "public"."arrival_extension"("id","journey_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_asked_person_id_company_fk" FOREIGN KEY ("asked_person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval" ADD CONSTRAINT "approval_decided_by_person_id_company_fk" FOREIGN KEY ("decided_by_person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "enrolment" ADD CONSTRAINT "enrolment_person_id_company_fk" FOREIGN KEY ("person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fallback" ADD CONSTRAINT "fallback_person_id_company_fk" FOREIGN KEY ("person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "incident" ADD CONSTRAINT "incident_journey_id_company_fk" FOREIGN KEY ("journey_id","company_id") REFERENCES "public"."journey"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "journey" ADD CONSTRAINT "journey_traveller_id_company_fk" FOREIGN KEY ("traveller_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "journey" ADD CONSTRAINT "journey_monitor_id_company_fk" FOREIGN KEY ("monitor_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_person_id_company_fk" FOREIGN KEY ("person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_journey_id_company_fk" FOREIGN KEY ("journey_id","company_id") REFERENCES "public"."journey"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_monitor_alert_id_company_fk" FOREIGN KEY ("monitor_alert_id","company_id") REFERENCES "public"."monitor_alert"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_journey_id_company_fk" FOREIGN KEY ("journey_id","company_id") REFERENCES "public"."journey"("id","company_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_acknowledged_by_person_id_company_fk" FOREIGN KEY ("acknowledged_by_person_id","company_id") REFERENCES "public"."person"("id","company_id") ON DELETE restrict ON UPDATE no action;
