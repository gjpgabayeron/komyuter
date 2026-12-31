import cors from "@fastify/cors";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "@fastify/type-provider-zod";
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type RawReplyDefaultExpression,
  type RawRequestDefaultExpression,
  type RawServerDefault,
} from "fastify";
import type { AuthService } from "../config/auth";
import type { Db } from "../config/db";
import type { Env } from "../config/env";
import { ApiError } from "./errors";
import { registerAdminRoutes } from "./index";
import { createOriginGuard, parseOrigins } from "./origin-guard";
import { securityHeaders } from "./security-headers";
import { registerSpa, resolveAdminDistDir } from "./spa";

export interface AppDeps {
  db: Db;
  auth: AuthService;
  env: Env;
}

export type AppInstance = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>,
  FastifyBaseLogger,
  ZodTypeProvider
>;

export function buildApp(deps: AppDeps): AppInstance {
  // `trustProxy` — the deployment puts this process behind the platform's edge
  // proxy, which terminates TLS and forwards to the container, so the socket peer
  // is always the proxy. Without this, `request.ip` is one constant for every
  // client, and the login throttle keys on exactly that value
  // (`api/auth-login.ts`) — so five failed sign-ins from anyone would block
  // sign-in for everyone for the full block window. Exactly one hop is trusted:
  // enough to accept the platform's `X-Forwarded-For`, not enough to trust a
  // chain a client could forge when the origin is reachable directly.
  //
  // Expressed as a function rather than the hop count `1` that said the same
  // thing, because fastify 5.12 narrowed `trustProxy` to exclude `number` and
  // now *fails closed* on it: `getTrustProxyFn` returns a function that trusts
  // nothing, so the numeric form would both fail `tsc` and, were the type
  // widened, silently restore the one-shared-`request.ip` bug above. `hop === 0`
  // is the direct translation of "trust only the socket peer" — the old `1`
  // compiled to `i < 1`.
  const app = Fastify({
    logger: true,
    trustProxy: (_address, hop) => hop === 0,
  }).withTypeProvider<ZodTypeProvider>();

  // Logout's contract is 204 for any token state, and clients legitimately
  // POST it with an empty body still carrying `content-type: application/json`;
  // Fastify's default JSON parser rejects that shape with
  // FST_ERR_CTP_EMPTY_JSON_BODY before the handler runs (surfacing as a
  // generic 500 through the error handler below). Treat an empty body as {}
  // so bodyless JSON posts reach their handlers; malformed JSON still fails.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body: string, done) => {
      if (!body) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body) as unknown);
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)));
      }
    },
  );

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // One parse drives both mechanisms: CORS decides which origins are offered
  // headers at all, and the guard below refuses a foreign `Origin` outright. They
  // used to disagree — CORS reflected any origin while the guard refused it — which
  // becomes a hole the moment someone adds a legitimate cross-origin consumer and
  // reasons from the CORS config alone. CORS stays rather than being dropped,
  // because local dev is genuinely cross-origin: Vite serves the SPA on :5173 and
  // the API listens on :3000.
  app.register(cors, { origin: parseOrigins(deps.env.ADMIN_ORIGINS) });

  // US4: origin allowlist, registered right after CORS so preflight is handled
  // first (T026).
  app.addHook("onRequest", createOriginGuard(deps.env.ADMIN_ORIGINS));

  // Security headers on every response — the SPA's HTML, the API's JSON and error
  // replies alike — because a `<meta>` CSP cannot express `frame-ancestors` and
  // nothing else sets these at all. Deliberately `onSend` rather than `onRequest`:
  // headers set in a request hook are absent from the replies the error handler and
  // the not-found handler generate, which are exactly the ones worth hardening.
  //
  // `NODE_ENV` is read here rather than through `loadEnv` because it is Node's own
  // convention, not application configuration; the image sets it to `production`,
  // and it gates HSTS only (see `security-headers.ts`).
  const responseSecurityHeaders = securityHeaders(
    process.env.NODE_ENV === "production",
  );
  app.addHook("onSend", async (_request, reply) => {
    for (const [name, value] of Object.entries(responseSecurityHeaders)) {
      reply.header(name, value);
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    const adminId = request.adminUserId;
    const logFields: Record<string, unknown> = {
      method: request.method,
      url: request.url,
      statusCode: reply.statusCode,
      outcome:
        reply.statusCode >= 400
          ? "failure"
          : reply.statusCode >= 300
            ? "redirect"
            : "success",
    };
    if (adminId) {
      logFields.adminId = adminId;
    }
    app.log.info(logFields, "admin request completed");
  });

  app.setErrorHandler((error: unknown, _request, reply) => {
    if (error instanceof ApiError) {
      reply.status(error.statusCode).send({
        success: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ?? {}),
        },
      });
      return;
    }
    if (error instanceof Error && "validation" in error) {
      reply.status(422).send({
        success: false,
        error: { code: "VALIDATION_ERROR", message: error.message },
      });
      return;
    }
    app.log.error(error);
    reply.status(500).send({
      success: false,
      error: { code: "INTERNAL", message: "Internal server error" },
    });
  });

  app.register(registerAdminRoutes, deps);

  // ADR-0018 §1: this API also serves the built admin SPA, so production needs
  // one origin and the shipped bundle carries no API hostname. Registered last
  // because its history fallback owns the app-wide 404.
  registerSpa(app, resolveAdminDistDir(deps.env.ADMIN_DIST_DIR));

  return app;
}
