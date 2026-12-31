CREATE TYPE "public"."ai_message_role" AS ENUM('user', 'assistant');--> statement-breakpoint
CREATE TABLE "ai_conversation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT 'New chat' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_conversation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" "ai_message_role" NOT NULL,
	"content" text NOT NULL,
	"parts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_message" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_conversation_company_id_id_uniq" ON "ai_conversation" USING btree ("company_id","id");--> statement-breakpoint
ALTER TABLE "ai_conversation" ADD CONSTRAINT "ai_conversation_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversation" ADD CONSTRAINT "ai_conversation_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_message" ADD CONSTRAINT "ai_message_company_id_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_message" ADD CONSTRAINT "ai_message_conversation_fk" FOREIGN KEY ("company_id","conversation_id") REFERENCES "public"."ai_conversation"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_conversation_company_user_updated_idx" ON "ai_conversation" USING btree ("company_id","user_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "ai_message_conversation_created_idx" ON "ai_message" USING btree ("conversation_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ai_message_company_idx" ON "ai_message" USING btree ("company_id");--> statement-breakpoint
CREATE POLICY "company_isolation" ON "ai_conversation" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());--> statement-breakpoint
CREATE POLICY "company_isolation" ON "ai_message" AS PERMISSIVE FOR ALL TO "waycheck_app" USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());