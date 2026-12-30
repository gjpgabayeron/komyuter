#!/usr/bin/env node
// G1 spike harness (ticket #104 / plan T007): prove one pinned Railway
// Postgres image offers PG17 + PostGIS with the server's exact geometry
// query shapes (apps/server/src/db/queries.ts).
//
// Usage (from the repo root; `pg` is resolved via apps/server — see below):
//   node deploy/g1-spike.mjs [--major 17] [--keep] [--attempts 5]
//
// Connection (never printed): G1_PG_URL wins; otherwise assembled from
// PGUSER / PGPASSWORD / POSTGRES_DB + G1_PROXY_HOST / G1_PROXY_PORT
// (the temporary TCP proxy used for local drills). Exit 0 iff every
// step verifies; 1 on a failed step; 2 on usage errors.

import { createRequire } from "node:module";

// `pg` is a server dependency; this script lives in deploy/, outside the
// workspace package, so resolve it through the server package explicitly.
const requireFromHere = createRequire(import.meta.url);
let pg;
try {
  pg = requireFromHere("pg");
} catch {
  pg = createRequire(new URL("../apps/server/package.json", import.meta.url))(
    "pg",
  );
}

const args = process.argv.slice(2);
function flagValue(name, fallback) {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) process.exit(2);
  return v;
}
const expectedMajor = Number(flagValue("--major", "17"));
const maxAttempts = Number(flagValue("--attempts", "5"));
const keepSchema = args.includes("--keep");
if (!Number.isInteger(expectedMajor) || expectedMajor <= 0) process.exit(2);
if (!Number.isInteger(maxAttempts) || maxAttempts < 1) process.exit(2);

function connectionString() {
  if (process.env.G1_PG_URL) return process.env.G1_PG_URL;
  const { PGUSER, PGPASSWORD, POSTGRES_DB, G1_PROXY_HOST, G1_PROXY_PORT } =
    process.env;
  if (
    !PGUSER ||
    !PGPASSWORD ||
    !POSTGRES_DB ||
    !G1_PROXY_HOST ||
    !G1_PROXY_PORT
  ) {
    process.exit(2);
  }
  const user = encodeURIComponent(PGUSER);
  const pass = encodeURIComponent(PGPASSWORD);
  return `postgresql://${user}:${pass}@${G1_PROXY_HOST}:${G1_PROXY_PORT}/${POSTGRES_DB}`;
}

// Explicit lifecycle state machine for the drill. Illegal transitions
// throw, so a step can never be skipped or re-entered silently.
const TRANSITIONS = {
  INIT: ["CONNECTING"],
  CONNECTING: ["CONNECTED", "FAILED"],
  CONNECTED: ["VERSION_VERIFIED", "FAILED"],
  VERSION_VERIFIED: ["EXTENSION_READY", "FAILED"],
  EXTENSION_READY: ["SCHEMA_READY", "FAILED"],
  SCHEMA_READY: ["SEEDED", "FAILED"],
  SEEDED: ["ROUND_TRIP_VERIFIED", "FAILED"],
  ROUND_TRIP_VERIFIED: ["SPATIAL_VERIFIED", "FAILED"],
  SPATIAL_VERIFIED: ["MARKER_WRITTEN", "FAILED"],
  MARKER_WRITTEN: ["CLEANED_UP", "DONE", "FAILED"],
  CLEANED_UP: ["DONE"],
  DONE: [],
  FAILED: [],
};
let state = "INIT";
function transition(to) {
  if (!TRANSITIONS[state].includes(to)) {
    throw new Error(`illegal transition ${state} -> ${to}`);
  }
  state = to;
  console.log(JSON.stringify({ step: state }));
}

const POINT = { type: "Point", coordinates: [121.0437, 14.5995] };
const LINE = {
  type: "LineString",
  coordinates: [
    [121.0, 14.5],
    [121.05, 14.55],
    [121.1, 14.6],
  ],
};

function coordsEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => coordsEqual(v, b[i]));
  }
  return Math.abs(a - b) < 1e-9;
}

let client;
let schemaCreated = false;
const evidence = {};
try {
  transition("CONNECTING");
  const url = connectionString();
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // A pg client cannot reconnect after a failed connect(), so each
    // attempt needs a fresh client.
    const candidate = new pg.Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
    });
    try {
      await candidate.connect();
      client = candidate;
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      await candidate.end().catch(() => undefined);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      }
    }
  }
  if (lastError) throw lastError;
  transition("CONNECTED");

  const ver = await client.query(
    "select current_setting('server_version') as version, current_setting('server_version_num')::int as version_num",
  );
  const major = Math.floor(ver.rows[0].version_num / 10000);
  evidence.serverVersion = ver.rows[0].version;
  evidence.major = major;
  if (major !== expectedMajor) {
    throw new Error(
      `expected PG major ${expectedMajor}, got ${major} (${ver.rows[0].version})`,
    );
  }
  transition("VERSION_VERIFIED");

  await client.query("create extension if not exists postgis");
  const ext = await client.query("select PostGIS_Version() as v");
  evidence.postgisVersion = ext.rows[0].v;
  if (!ext.rows[0].v) throw new Error("PostGIS_Version() returned nothing");
  transition("EXTENSION_READY");

  await client.query(
    "drop table if exists g1_probe_line, g1_probe_point, g1_probe_marker",
  );
  await client.query(
    "create table g1_probe_point (geom geometry(Point,4326) not null)",
  );
  await client.query(
    "create table g1_probe_line (geom geometry(LineString,4326) not null)",
  );
  await client.query(
    "create table g1_probe_marker (id serial primary key, note text not null, at timestamptz not null default now())",
  );
  schemaCreated = true;
  transition("SCHEMA_READY");

  // Exact server shapes from queries.ts: ST_GeomFromGeoJSON(json)::geometry(T,4326)
  // on write, ST_AsGeoJSON(col)::jsonb on read.
  await client.query(
    "insert into g1_probe_point values (ST_GeomFromGeoJSON($1)::geometry(Point,4326))",
    [JSON.stringify(POINT)],
  );
  await client.query(
    "insert into g1_probe_line values (ST_GeomFromGeoJSON($1)::geometry(LineString,4326))",
    [JSON.stringify(LINE)],
  );
  transition("SEEDED");

  const pointBack = await client.query(
    "select ST_AsGeoJSON(geom)::jsonb as g from g1_probe_point",
  );
  const lineBack = await client.query(
    "select ST_AsGeoJSON(geom)::jsonb as g from g1_probe_line",
  );
  if (!coordsEqual(pointBack.rows[0].g.coordinates, POINT.coordinates)) {
    throw new Error("point round-trip mismatch");
  }
  if (!coordsEqual(lineBack.rows[0].g.coordinates, LINE.coordinates)) {
    throw new Error("linestring round-trip mismatch");
  }
  transition("ROUND_TRIP_VERIFIED");

  // Meter math shape from queries.ts: ::geography casts with ST_DWithin/ST_Distance.
  const onLine = await client.query(
    "select ST_DWithin(ST_GeomFromGeoJSON($1)::geography, geom::geography, 100) as within, ST_Distance(ST_GeomFromGeoJSON($1)::geography, geom::geography) as meters from g1_probe_line",
    [JSON.stringify({ type: "Point", coordinates: [121.0, 14.5] })],
  );
  evidence.distanceMeters = onLine.rows[0].meters;
  if (onLine.rows[0].within !== true || onLine.rows[0].meters >= 1) {
    throw new Error("spatial ::geography check failed");
  }
  transition("SPATIAL_VERIFIED");

  const marker = await client.query(
    "insert into g1_probe_marker (note) values ('g1-pre-restore-drill') returning at",
  );
  evidence.markerAt = marker.rows[0].at.toISOString();
  transition("MARKER_WRITTEN");
} catch (err) {
  console.log(
    JSON.stringify({
      step: "FAILED",
      from: state,
      message: String(err?.message ?? err),
    }),
  );
  transition("FAILED");
  process.exitCode = 1;
} finally {
  if (client) {
    try {
      if (schemaCreated && !keepSchema) {
        await client.query(
          "drop table if exists g1_probe_line, g1_probe_point, g1_probe_marker",
        );
        if (state !== "FAILED") transition("CLEANED_UP");
      }
    } catch (cleanupErr) {
      // Cleanup failure must not mask the verified result; the tables are
      // dropped on the next run's SCHEMA_READY step regardless.
      console.log(
        JSON.stringify({
          step: "CLEANUP_FAILED",
          message: String(cleanupErr?.message ?? cleanupErr),
        }),
      );
    }
    await client.end().catch(() => undefined);
  }
}
if (state !== "FAILED") {
  transition("DONE");
  console.log(JSON.stringify({ step: "EVIDENCE", ...evidence }));
}
