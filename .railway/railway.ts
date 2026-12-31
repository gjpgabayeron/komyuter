import {
  defineRailway,
  github,
  image,
  volume,
  preserve,
  project,
  service,
} from "railway/iac";

/**
 * Configuration as code for the `komyuter` Railway project (ADR-0022 §2).
 *
 * One authoring file describes both long-lived environments. The program runs
 * once per linked environment, so `ctx.isEnvironment("production")` is the only
 * place the two differ: the branch, the custom domain, the origin allow-list,
 * the EXPECTED_* guards and App Sleeping. The image and the service shape are
 * the same, which is what lets a Release be promoted rather than rebuilt
 * (ADR-0018 §2).
 *
 * **Shape only, never values.** Secrets stay in Railway and are imported through
 * `preserve()` (ADR-0022 §2.4), so this file records no secret and no generated
 * service domain. `railway.json` and `railway.toml` are never used — the format
 * cannot be adopted by a new service and stops being read on 2026-12-01
 * (ADR-0022 §2.2).
 *
 * Both environments' Postgres databases are declared here too (ADR-0035,
 * PR-C; reconciled to the live manual provisioning in Phase 7): one Railway
 * Postgres (PG17 + PostGIS) per environment, reached over the private
 * network. This file is applied per environment only inside that
 * environment's cutover window — staging first, production at its flip — so
 * `railway config plan --environment <env>` is reviewed before every apply.
 */
export default defineRailway((ctx) => {
  const production = ctx.isEnvironment("production");

  // One Railway Postgres per environment (ADR-0035): the G1-proven PG17 image
  // with PostGIS, on a volume at the image's data directory, in the same
  // region as the app service. Declared as a plain service — not the generic
  // `database()` node, and not the `postgres()` helper, which pins PG18 with
  // no image override — to match the live manual provisioning from Phases 5/6
  // exactly, so the drift plan is empty. CLI service names are project-unique,
  // hence `postgres` (staging) vs `postgresprod` (production). All ten engine
  // variables are preserved, never written, so no generated credential enters
  // source. Volume backup schedules are set in the dashboard (Phase 5/6
  // follow-up, still pending in Phase 7).
  const dbVolume = volume(
    production ? "postgresprod-volume" : "postgres-volume-z68e",
    { sizeMB: 5000, region: "asia-southeast1-eqsg3a" },
  );

  const postgresDb = service(production ? "postgresprod" : "postgres", {
    source: image("ghcr.io/railwayapp-templates/postgres-ssl:17"),
    replicas: { "asia-southeast1-eqsg3a": 1 },
    env: {
      DATABASE_URL: preserve(),
      PGDATA: preserve(),
      PGDATABASE: preserve(),
      PGHOST: preserve(),
      PGPASSWORD: preserve(),
      PGPORT: preserve(),
      PGUSER: preserve(),
      POSTGRES_DB: preserve(),
      POSTGRES_PASSWORD: preserve(),
      POSTGRES_USER: preserve(),
    },
    volumeMounts: {
      "/var/lib/postgresql/data": dbVolume,
    },
  });

  const komyuter = service("komyuter", {
    // Staging tracks `dev`; production tracks `main`. The branch is per
    // environment, not per service (ADR-0021 §2-3). `checkSuites` refuses a
    // commit whose CI pipeline is red (ADR-0022 §5.4).
    source: github("gjpgabayeron/komyuter", {
      branch: production ? "main" : "dev",
      checkSuites: true,
    }),

    build: {
      // An explicit builder, never framework auto-detection: this is a pnpm +
      // turbo workspace, which is the case auto-detecting builders get wrong
      // (ADR-0018 §3, ADR-0022 §1.2).
      buildEnvironment: "V3",
      builder: "DOCKERFILE",
      dockerfilePath: "Dockerfile",

      // Exactly what the image is built from, so a docs-only or mobile-only
      // push does not rebuild and redeploy the API (ADR-0022 §5.3). Every
      // workspace manifest is listed — `apps/mobile`'s included — because the
      // Dockerfile's dependency layer COPYs all of them, and
      // `db/migrations/**` and `deploy/**` are there because the image
      // carries the chain and the guarded pre-deploy runner the step executes.
      watchPatterns: [
        "Dockerfile",
        ".dockerignore",
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ".npmrc",
        "turbo.json",
        "apps/mobile/package.json",
        "apps/server/**",
        "apps/admin/**",
        "packages/shared/**",
        "packages/ui/**",
        "db/migrations/**",
        "deploy/**",
      ],
    },

    // Exists, needs no authentication, and proves the container reaches
    // Postgres — which is what a platform health check requires (ADR-0022 §5.1).
    healthcheck: "/api/status",

    // The guarded migration runner the image carries (deploy/pre-deploy.mjs).
    // It refuses to run unless RAILWAY_ENVIRONMENT_NAME and EXPECTED_ENVIRONMENT
    // agree, then applies the chain (deploy/db-migrate.mjs) before the new
    // container serves traffic (ADR-0022 §3.1). A failure fails the deployment;
    // the previous healthy container keeps serving (docs/DEPLOY.md §3.4).
    preDeploy: ["/app/deploy/pre-deploy.mjs"],

    // Singapore, one replica. The nearest platform region to Iloilo City and
    // the same region in both environments, so a latency difference between
    // them is never a variable under test (ADR-0022 §6.1-6.2).
    replicas: { "asia-southeast1-eqsg3a": 1 },

    deploy: {
      // A crash loop is reported rather than restarted forever (ADR-0022 §5.2).
      // Do not set restartPolicyType here: Railway's effective default is
      // ON_FAILURE, but the stored service config reports the default as null,
      // so an explicit "ON_FAILURE" plans as permanent drift. The effective
      // policy is still ON_FAILURE; the bounded retry count stays explicit.
      restartPolicyMaxRetries: 5,
      // Explicit false (not omission): the live services were created with
      // IPv6 egress on, and an omitted key plans as unmanaged drift that
      // apply does not clear. Nothing needs public IPv6 egress; the
      // database is reached over the private network (ADR-0035).
      ipv6EgressEnabled: false,
      limitOverride: {
        containers: { cpu: 4, memoryBytes: 4000000000 },
      },
      // The migration step gets 300s before the platform fails the deployment;
      // the chain takes well under that (ADR-0022 §3.1).
      preDeployTimeoutSeconds: 300,
      // Staging only. Production must not sleep: a cold start adds seconds to
      // the first request (ADR-0022 §8.2). Production *omits* the key rather
      // than writing `false`: Railway stores an unset/sleeping-off value as
      // `null` and plans an explicit `false` as permanent drift (the same
      // stored-default asymmetry as `restartPolicyType` above). The platform
      // default is no sleeping, so omission expresses the same policy and
      // keeps `railway config plan` clean.
      ...(production ? {} : { sleepApplication: true }),
    },

    // The custom domain per environment. No generated domain is recorded:
    // Railway owns those. `ADMIN_ORIGINS` must match this hostname.
    //
    // Staging moved to `komyuter-dev` so the bare `komyuter.gjpgabayeron.dev`
    // is free for production at go-live (ticket #79). Operational order matters
    // and is not expressible here: add the new domain and its DNS record first,
    // wait for the certificate, verify a sign-in on the new hostname, and only
    // then drop the old origin from `ADMIN_ORIGINS` — otherwise there is a
    // window with no working origin. The cutover procedure is docs/DEPLOY.md
    // §3.9.
    domains: [
      {
        domain: production
          ? "komyuter.gjpgabayeron.dev"
          : "komyuter-dev.gjpgabayeron.dev",
        port: 8080,
      },
    ],

    // Secrets are preserved rather than written, so no value enters source
    // (ADR-0022 §2.4). `ADMIN_ORIGINS` is a literal, not preserved, because it
    // is not a secret and must track the custom domain above — the origin guard
    // refuses any request whose `Origin` is not allow-listed (ADR-0021). The
    // EXPECTED_ENVIRONMENT is the pre-deploy runner's environment guard
    // (deploy/pre-deploy.mjs); it is not a secret, so it is a literal.
    // RAILWAY_ENVIRONMENT_NAME is absent because the platform
    // injects it. `ADMIN_EMAIL` and `ADMIN_PASSWORD` are absent on purpose —
    // they are not service variables at all, because the running server never
    // reads them (ADR-0022 §9).
    env: {
      ADMIN_ORIGINS: production
        ? "https://komyuter.gjpgabayeron.dev"
        : "https://komyuter-dev.gjpgabayeron.dev",
      ALLOW_DEV_CREDENTIAL: "false",
      // Required by the server env schema (the process refuses to boot
      // without it); preserved like the other secrets — the operator sets
      // the value in the dashboard at provisioning (Phase 5).
      BETTER_AUTH_SECRET: preserve(),
      // The private-network reference to this environment's Railway Postgres
      // (declared above), so no credential enters source and the database
      // needs no public endpoint (ADR-0035).
      DATABASE_URL: postgresDb.env.DATABASE_URL,
      EXPECTED_ENVIRONMENT: production ? "production" : "staging",
      MAPBOX_SECRET_TOKEN: preserve(),
      NODE_ENV: "production",
      PORT: "8080",
    },
  });

  return project("komyuter", {
    environments: ["staging", "production"],
    resources: [komyuter, postgresDb, dbVolume],
  });
});
