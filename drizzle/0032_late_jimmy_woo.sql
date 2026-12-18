CREATE TYPE "public"."monitor_alert_stage" AS ENUM('sms', 'sms_retry', 'voice');--> statement-breakpoint
ALTER TYPE "public"."message_status" ADD VALUE 'cancelled' BEFORE 'received';--> statement-breakpoint
CREATE TABLE "monitor_alert" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitor_alert_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"company_id" uuid NOT NULL,
	"journey_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"origin_key" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"arrival_round" integer,
	"current_step" integer DEFAULT 1 NOT NULL,
	"stage" "monitor_alert_stage" DEFAULT 'sms' NOT NULL,
	"ack_due_at" timestamp with time zone,
	"ever_delivered" boolean DEFAULT false NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by_person_id" uuid,
	"acknowledged_by_user_id" text,
	"exhausted_at" timestamp with time zone,
	"exhaustion_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitor_alert_company_origin_uniq" UNIQUE("company_id","origin_key"),
	CONSTRAINT "monitor_alert_id_range" CHECK ("monitor_alert"."id" between 1 and 2147483647),
	CONSTRAINT "monitor_alert_purpose_values" CHECK ("monitor_alert"."purpose" in ('monitor_alert_missed_checkin', 'monitor_alert_not_arrived', 'monitor_alert_incident', 'monitor_alert_extension_denied')),
	CONSTRAINT "monitor_alert_arrival_round" CHECK (("monitor_alert"."arrival_round" is null or "monitor_alert"."purpose" = 'monitor_alert_not_arrived') and ("monitor_alert"."arrival_round" is null or "monitor_alert"."arrival_round" >= 0)),
	CONSTRAINT "monitor_alert_step_positive" CHECK ("monitor_alert"."current_step" > 0),
	CONSTRAINT "monitor_alert_ack_actor" CHECK (("monitor_alert"."acknowledged_at" is null) = ("monitor_alert"."acknowledged_by_person_id" is null and "monitor_alert"."acknowledged_by_user_id" is null) and ("monitor_alert"."acknowledged_by_person_id" is null or "monitor_alert"."acknowledged_by_user_id" is null)),
	CONSTRAINT "monitor_alert_exhaustion_recorded" CHECK (("monitor_alert"."exhausted_at" is null) = ("monitor_alert"."exhaustion_reason" is null)),
	CONSTRAINT "monitor_alert_exhaustion_reason_values" CHECK ("monitor_alert"."exhaustion_reason" is null or "monitor_alert"."exhaustion_reason" in ('undelivered', 'unacknowledged'))
);
--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "monitor_ack_timeout_min" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "message_log" ADD COLUMN "monitor_alert_id" integer;--> statement-breakpoint
ALTER TABLE "message_log" ADD COLUMN "monitor_alert_step" integer;--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_journey_id_journey_id_fk" FOREIGN KEY ("journey_id") REFERENCES "public"."journey"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_acknowledged_by_person_id_person_id_fk" FOREIGN KEY ("acknowledged_by_person_id") REFERENCES "public"."person"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monitor_alert" ADD CONSTRAINT "monitor_alert_acknowledged_by_user_id_auth_user_id_fk" FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "public"."auth_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "monitor_alert_company_journey_idx" ON "monitor_alert" USING btree ("company_id","journey_id");--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_monitor_alert_id_monitor_alert_id_fk" FOREIGN KEY ("monitor_alert_id") REFERENCES "public"."monitor_alert"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_log_monitor_alert_step_uniq" ON "message_log" USING btree ("monitor_alert_id","monitor_alert_step") WHERE "message_log"."monitor_alert_id" is not null;--> statement-breakpoint
ALTER TABLE "company" ADD CONSTRAINT "company_monitor_ack_timeout_range" CHECK ("company"."monitor_ack_timeout_min" between 1 and 60);--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_monitor_alert_pair" CHECK (("message_log"."monitor_alert_id" is null) = ("message_log"."monitor_alert_step" is null));--> statement-breakpoint
ALTER TABLE "message_log" ADD CONSTRAINT "message_log_monitor_alert_step_positive" CHECK ("message_log"."monitor_alert_step" is null or "message_log"."monitor_alert_step" > 0);