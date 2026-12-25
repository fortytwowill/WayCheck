-- Enrolment links are credentials; texts that already have their final status drop them.
UPDATE "message_log"
  SET "body" = regexp_replace("body", '/enrol/[A-Za-z0-9_-]+', '/enrol/[removed]')
  WHERE "purpose" = 'enrolment_invitation' AND "status" NOT IN ('pending', 'sending');
