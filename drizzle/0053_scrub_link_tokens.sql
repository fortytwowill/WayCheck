-- Link tokens are credentials; finished texts and stored bug reports drop them.
UPDATE "message_log"
  SET "body" = regexp_replace("body", '/(enrol|journey)/[^\s/?#]+', '/\1/[removed]', 'g')
  WHERE "status" NOT IN ('pending', 'sending') AND "body" ~ '/(enrol|journey)/';
--> statement-breakpoint
UPDATE "bug_report"
  SET "route" = regexp_replace("route", '/(enrol|journey)/[^\s/?#]+', '/\1/[removed]', 'g'),
      "description" = regexp_replace("description", '/(enrol|journey)/[^\s/?#]+', '/\1/[removed]', 'g')
  WHERE "route" ~ '/(enrol|journey)/' OR "description" ~ '/(enrol|journey)/';
