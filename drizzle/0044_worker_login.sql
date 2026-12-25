-- The job queue gets its own login, so SQL run as the app role can add jobs but
-- not delete or change them. `scripts/migrate.ts` grants the queue and sets the
-- password.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'waycheck_worker') THEN
    CREATE ROLE "waycheck_worker" NOINHERIT;
  END IF;
END $$;
