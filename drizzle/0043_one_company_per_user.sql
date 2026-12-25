DROP INDEX "auth_member_user_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "auth_member_user_uniq" ON "auth_member" USING btree ("user_id");