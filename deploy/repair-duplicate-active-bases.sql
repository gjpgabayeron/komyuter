-- Repair script for duplicate active base Directions (audit W1).
--
-- Run this only when `supabase/migrations/0018_direction_base_preflight.sql`
-- names Routes. It keeps the EARLIEST active base per Route (by creation time,
-- then id) and deactivates the rest. Rows are kept as history: nothing is
-- deleted, and their stops, detours and restrictions stay attached.
--
-- Not a migration: the preflight must stop the chain before the unique index,
-- so this is the operator's repair step between the failure and a re-run.
-- Safe to run when there are no duplicates: it updates zero rows.

WITH ranked AS (
  SELECT
    direction_id,
    row_number() OVER (
      PARTITION BY route_id
      ORDER BY created_at ASC, direction_id ASC
    ) AS rank
  FROM directions
  WHERE is_active AND direction_kind = 'base'
)
UPDATE directions AS d
SET is_active = false,
    updated_at = now()
FROM ranked AS r
WHERE d.direction_id = r.direction_id
  AND r.rank > 1;
