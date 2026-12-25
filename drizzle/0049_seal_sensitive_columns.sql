-- The condition answers are sealed at rest, so their columns hold text. The
-- conversion keeps the values; `bun run db:migrate` seals them afterwards. The
-- range checks cannot read a sealed value: the declaration validates the ranges.
ALTER TABLE "declared_condition" DROP CONSTRAINT "declared_condition_minutes_range";--> statement-breakpoint
ALTER TABLE "declared_condition" DROP CONSTRAINT "declared_condition_physical_range";--> statement-breakpoint
ALTER TABLE "declared_condition" DROP CONSTRAINT "declared_condition_mental_range";--> statement-breakpoint
ALTER TABLE "declared_condition" ALTER COLUMN "minutes_slept" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "declared_condition" ALTER COLUMN "physical_condition" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "declared_condition" ALTER COLUMN "mental_condition" SET DATA TYPE text;
