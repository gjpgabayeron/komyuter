-- Migration 0019: at most one active base Direction per Route
-- (ADR-0020 §amendment, audit W1).
--
-- Creating is not a save: a POST may only create a Direction pair on a Route
-- with no active Direction. This partial unique index is the last line of
-- defence for two concurrent creates that both pass the API guard; the loser
-- gets `DIRECTION_EXISTS` instead of corrupting the pair.
--
-- Deactivated rows are outside the index, so a fully withdrawn pair can be
-- superseded by a fresh plot.

CREATE UNIQUE INDEX "directions_one_active_base"
  ON "directions" ("route_id")
  WHERE "is_active" AND "direction_kind" = 'base';
