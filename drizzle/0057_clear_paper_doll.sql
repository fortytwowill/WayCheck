CREATE TYPE "public"."ai_provider" AS ENUM('anthropic', 'openai_compatible');--> statement-breakpoint
ALTER TABLE "company_credential" ADD COLUMN "ai_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "company_credential" ADD COLUMN "ai_provider" "ai_provider";--> statement-breakpoint
ALTER TABLE "company_credential" ADD COLUMN "ai_model" text;--> statement-breakpoint
ALTER TABLE "company_credential" ADD COLUMN "ai_base_url" text;--> statement-breakpoint
ALTER TABLE "company_credential" ADD COLUMN "ai_api_key_encrypted" text;