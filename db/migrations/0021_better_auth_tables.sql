-- Better Auth identity tables (ADR-0035, plan T011).
--
-- Additive only: nothing existing is altered. The GoTrue schema stays until
-- the PR-C cutover retires it — 0002's admin_users -> auth.users FK and
-- 0006's Data API grants are untouched here. Column shapes are exactly the
-- ones the G2 spike proved against @better-auth/drizzle-adapter 1.7.32.
create table "user" (
	"id" text primary key,
	"name" text not null,
	"email" text not null unique,
	"emailVerified" boolean not null default false,
	"image" text,
	"createdAt" timestamp not null,
	"updatedAt" timestamp not null,
	"role" text not null default 'user',
	"banned" boolean default false,
	"banReason" text,
	"banExpires" timestamp
);
--> statement-breakpoint
create table "session" (
	"id" text primary key,
	"expiresAt" timestamp not null,
	"token" text not null unique,
	"createdAt" timestamp not null,
	"updatedAt" timestamp not null,
	"ipAddress" text,
	"userAgent" text,
	"impersonatedBy" text,
	"userId" text not null references "user" ("id")
);
--> statement-breakpoint
create table "account" (
	"id" text primary key,
	"accountId" text not null,
	"providerId" text not null,
	"userId" text not null references "user" ("id"),
	"accessToken" text,
	"refreshToken" text,
	"idToken" text,
	"accessTokenExpiresAt" timestamp,
	"refreshTokenExpiresAt" timestamp,
	"scope" text,
	"password" text,
	"createdAt" timestamp not null,
	"updatedAt" timestamp not null
);
--> statement-breakpoint
create table "verification" (
	"id" text primary key,
	"identifier" text not null,
	"value" text not null,
	"expiresAt" timestamp not null,
	"createdAt" timestamp,
	"updatedAt" timestamp
);
--> statement-breakpoint
create index "session_userId_idx" on "session" ("userId");
--> statement-breakpoint
create index "account_userId_idx" on "account" ("userId");
--> statement-breakpoint
create index "verification_identifier_idx" on "verification" ("identifier");
