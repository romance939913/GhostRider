# ADR-008: Better Auth with sessions in Postgres

- **Status:** Accepted
- **Date:** 2026-12-30
- **Deciders:** Brennan Romance

## Context

From M3 on, journeys belong to users, so the API has to know who is asking. The [spec](../v1-product-spec.md) calls for email and password or GitHub sign-in, with one user per account. Two questions follow: who writes the security-sensitive code (hashing, tokens, cookies, cross-site checks), and what proves a request comes from a signed-in user.

One API serves users, and it queries Postgres on nearly every request.

## Decision

**[Better Auth](https://better-auth.com) handles accounts and sessions**, inside the API, with its tables in our Drizzle schema.

**Sessions are rows in Postgres.** The browser holds a random token in an `HttpOnly`, `SameSite=Lax` cookie, signed with `AUTH_SECRET`. Every request looks the session up, so deleting the row signs that browser out immediately.

Around the library:

- **Only the endpoints we use are reachable**: sign up, sign in, sign out. Better Auth serves dozens, and its serious vulnerabilities this year were in features we don't use (one-time codes by email, the OAuth proxy, magic links). Adding an endpoint is a one-line, reviewed change.
- **Routes are private by default.** They're registered inside a scope that answers 401 without a session; public routes are the exception.
- **One origin for the browser.** The web app forwards `/api/*` to the API, so the cookie works without CORS. This is a Next.js proxy, not `rewrites`, because rewrites are fixed at build time and the API's address is only known at run time.
- **Email and password only for now.** GitHub sign-in waits for M5: it needs a deployed callback URL, and linking it to accounts whose email was never verified would let someone claim an address first and take over the account later.

## Consequences

**Positive**

- Signing out, and later changing a password, really ends access.
- Little security-sensitive code of our own, and tests on a real Postgres for the behavior we rely on.
- GitHub sign-in and password resets are configuration and an endpoint, not new systems.

**Negative**

- We depend on a young library that ships security fixes often. Dependabot has to be acted on.
- Every signed-in request costs an extra lookup or two by indexed columns.
- Better Auth decides the shape of four tables. A test fails if an upgrade needs a column we don't have.
- Passwords are hashed with scrypt, the library's default, not argon2id as first planned. It's built into Node, so there's no native dependency.

**Known gaps, for later milestones**

- Signing up with a taken email says so. Hiding that needs verification emails (M4).
- Sign-in rate limits count per connection address, in memory. Behind the web app every user shares its address, so M5 must pass on the real one from a trusted proxy, and move the counts to Redis if there's more than one API.
- Expired sessions are only deleted when someone presents them. The daily cleanup job should remove the rest.

## Alternatives considered

- **JWTs as sessions.** The token proves itself, so no lookup is needed, which pays off when many services check users without sharing a database. Here one API does, and it's querying Postgres anyway. The price would be that a stolen token works until it expires, even after signing out. The usual fix, short-lived tokens plus refresh tokens in a database, is database sessions with more parts.
- **Our own sessions.** An exact fit and no dependency, but it means owning hashing, cookies, cross-site checks and rate limits now, and OAuth and resets later. Auth isn't what this project sets out to show.
- **Auth.js.** Now in maintenance under the Better Auth team, who point new projects to Better Auth.
- **Lucia.** Deprecated.
- **A hosted service** (Clerk, Auth0). Fast to add, but user data lives elsewhere, and `docker compose up` would no longer run the whole product.
