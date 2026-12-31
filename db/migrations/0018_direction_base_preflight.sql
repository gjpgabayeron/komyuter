-- Migration 0018: preflight for the one-active-base invariant (ADR-0020
-- §amendment, audit W1).
--
-- `directions_one_active_base` (0019) cannot be created while a Route has two
-- active base Directions: the previous create path could re-kind an existing
-- Direction, and two concurrent creates could both commit. This migration
-- refuses to proceed and names the Routes that need repair, so a constraint
-- violation is never the first thing an operator sees.
--
-- Repair script: `deploy/repair-duplicate-active-bases.sql`. When this
-- migration reports Routes, run that script against the same database (it
-- keeps the earliest active base per Route and deactivates the rest), then
-- re-run the migration chain.

DO $$
DECLARE
  duplicates text;
BEGIN
  SELECT string_agg(route_id || ' (' || active_bases || ' active bases)', ', ')
  INTO duplicates
  FROM (
    SELECT route_id, count(*) AS active_bases
    FROM directions
    WHERE is_active AND direction_kind = 'base'
    GROUP BY route_id
    HAVING count(*) > 1
  ) AS dupes;

  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot enforce one active base Direction per Route. Repair these Routes first: %',
      duplicates;
  END IF;
END
$$;
