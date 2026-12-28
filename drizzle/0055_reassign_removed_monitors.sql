-- A Monitor removed from the list now hands over their live Journeys. Those
-- removed before this did not: give theirs to the Monitor at the top of the list.
UPDATE "journey" j
  SET "monitor_id" = top.person_id, "updated_at" = now()
  FROM (
    SELECT DISTINCT ON (company_id) company_id, person_id
      FROM "fallback" WHERE ladder = 'monitor'
      ORDER BY company_id, position
  ) top
  WHERE top.company_id = j.company_id
    AND j.state IN ('declaring', 'ready', 'underway')
    AND NOT EXISTS (
      SELECT 1 FROM "fallback" f
        WHERE f.company_id = j.company_id AND f.ladder = 'monitor' AND f.person_id = j.monitor_id
    );
