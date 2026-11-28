---
id: T-013
title: Implement the OIDC JWT authenticator with cached JWKS and configurable claim names
milestone: M1
status: todo
depends_on: [T-011]
size: M
---

# T-013: Implement the OIDC JWT authenticator with cached JWKS and configurable claim names

## Context
Callers (platform admins, vendor admins, operators) present OIDC JWTs from the existing identity
provider. The API verifies the signature against the IdP's JWKS and checks issuer, audience,
expiry and algorithm. It then maps the claims to the caller's role, `platform_id` and `vendor_id`.
The claim names are configurable, because the IdP's exact names are still open (OQ-2). The server
(T-012) takes any `Authenticator`, and this task provides the real one. JWT handling stays behind
this one file, so the library can be swapped (OQ-7).

## Objective
`createJwtAuthenticator(config)` returns an `Authenticator` that accepts valid tokens and throws
`UnauthenticatedError` for every invalid case below.

## Scope
**In scope**
- `src/api/auth.ts` and its unit tests.

**Out of scope** (handled elsewhere: do not implement)
- Authorization (roles, tenants, allowlist) → T-012
- Wiring into `src/api/main.ts` → T-018

## Inputs from dependencies
| From | Module path | Names used |
|------|-------------|------------|
| T-011 | `src/api/types.ts` | `Authenticator`, `Claims` |
| T-011 | `src/api/api-error.ts` | `UnauthenticatedError` |
| T-001 | `src/shared/identity.ts` | `Role`, `ROLES` |
| T-001 | `src/config/env.ts` | `Config.oidc` (`issuer`, `audience`, `jwksUrl`, `claimRole`, `claimPlatformId`, `claimVendorId`) |
| T-001 | `package.json` | `jose` (installed) |

- Config defaults: `oidc.audience` is `balance-service`, and the claim names are `role`, `platform_id` and `vendor_id`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/api/auth.ts` | |
| create | `test/unit/api/auth.test.ts` | |

**Follow the pattern in:** `src/api/authorize.ts` (T-012) if merged: small pure helpers around one exported factory.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `jose@^6.2.18` | `createRemoteJWKSet` (caching, cooldown, fetch timeout), `jwtVerify`. In tests: `generateKeyPair`, `SignJWT`, `exportJWK`, `createLocalJWKSet`. Accepted single-maintainer exception (OQ-7) | no (already present) |

**Contracts to implement** (do not change)
```ts
// src/api/auth.ts
import type { JWTVerifyGetKey } from 'jose';
export interface JwtAuthenticatorConfig {
  issuer: string; audience: string; jwksUrl: string;
  claimNames: { role: string; platformId: string; vendorId: string };
}
export function createJwtAuthenticator(config: JwtAuthenticatorConfig, options?: { keySet?: JWTVerifyGetKey }): Authenticator;
// options.keySet replaces the remote JWKS (tests)
```

**Behavior and rules**
- Default key set: `createRemoteJWKSet(new URL(jwksUrl), { cacheMaxAge: 600_000, cooldownDuration: 30_000, timeoutDuration: 5_000 })`,
  created **once** per authenticator. `jose` keeps the last good JWKS in memory, so tokens signed
  with known keys keep working while the IdP is unreachable.
- `authenticate(header)`:
  1. The header must match `^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$`, else
     `UnauthenticatedError('missing or malformed bearer token')`.
  2. `jwtVerify(token, keySet, { issuer, audience, algorithms: ['RS256', 'ES256'], clockTolerance: 60 })`.
     Any `jose` error → `UnauthenticatedError` with a short reason (e.g. `'token expired'`,
     `'invalid issuer'`). Never include the token.
  3. Claims: `sub` must be a non-empty string. `role = payload[claimNames.role]` must be in `ROLES`.
     - `platform_admin` requires a string `platformId` claim (`vendorId` → null).
     - `vendor_admin` requires both `platformId` and `vendorId` strings.
     - `operator` ignores both and returns nulls.
     - A required claim is missing or isn't a string → `UnauthenticatedError('missing claim <name>')`.
  4. Return `{ sub, role, platformId, vendorId }`.
- `exp` is required (reject tokens without it). `nbf` is honored by `jose` with the same 60 s tolerance.

## Provides
- `createJwtAuthenticator`, `JwtAuthenticatorConfig` from `src/api/auth.ts`, used by T-018's `src/api/main.ts`.

## Acceptance criteria
- [ ] A valid RS256 and a valid ES256 token produce the correct `Claims` for each role.
- [ ] Wrong issuer, wrong audience, expired (beyond 60 s), HS256, no `exp`, a bad signature, a malformed header and missing role claims all throw `UnauthenticatedError`.
- [ ] Custom claim names (`role → 'https://idp/role'`) are honored.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| unit | vendor admin | RS256, role vendor_admin, platform_id P1, vendor_id V1 | `{ sub, role: 'vendor_admin', platformId: 'P1', vendorId: 'V1' }` |
| unit | platform admin | ES256, role platform_admin, P1 | `vendorId null` |
| unit | operator | role operator plus stray platform_id | both null |
| unit | issuer | `iss` = other | `UnauthenticatedError` |
| unit | audience | `aud` = other | `UnauthenticatedError` |
| unit | skew | `exp` 30 s ago / 90 s ago | accepted / rejected |
| unit | alg | HS256 token | rejected |
| unit | no exp | token without `exp` | rejected |
| unit | bad signature | signed by another key | rejected |
| unit | header | missing, `Basic x`, `Bearer abc` | rejected |
| unit | claims | vendor_admin without vendor_id, unknown role, empty sub | rejected, message names the claim |
| unit | custom names | config claim role `https://idp/role` | read from that claim |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
