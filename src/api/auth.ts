import { createRemoteJWKSet, errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { ROLES, type Role } from '../shared/identity.ts';
import { UnauthenticatedError } from './api-error.ts';
import type { Authenticator, Claims } from './types.ts';

export interface JwtAuthenticatorConfig {
  issuer: string;
  audience: string;
  jwksUrl: string;
  /** The token claims that carry the role, platform and vendor, which differ between IdPs. */
  claimNames: { role: string; platformId: string; vendorId: string };
}

const BEARER_TOKEN_PATTERN = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;
const ALLOWED_ALGORITHMS = ['RS256', 'ES256'];
const CLOCK_TOLERANCE_SECONDS = 60;
const JWKS_CACHE_MAX_AGE_MS = 600_000;
const JWKS_COOLDOWN_MS = 30_000;
const JWKS_FETCH_TIMEOUT_MS = 5_000;

const REASON_BY_JOSE_CODE: Readonly<Record<string, string>> = {
  ERR_JWT_EXPIRED: 'token expired',
  ERR_JOSE_ALG_NOT_ALLOWED: 'algorithm not allowed',
  ERR_JWS_SIGNATURE_VERIFICATION_FAILED: 'invalid signature',
  ERR_JWKS_NO_MATCHING_KEY: 'unknown signing key',
  ERR_JWS_INVALID: 'malformed token',
  ERR_JWT_INVALID: 'malformed token',
};

/**
 * Creates the authenticator for OIDC bearer tokens. It verifies the signature against the
 * IdP's JWKS, which is fetched once and cached; the last good key set keeps working while the
 * IdP is unreachable. It then maps the configured claims to the caller's role and tenant.
 */
export function createJwtAuthenticator(
  config: JwtAuthenticatorConfig,
  options: { keySet?: JWTVerifyGetKey } = {},
): Authenticator {
  const keySet =
    options.keySet ??
    createRemoteJWKSet(new URL(config.jwksUrl), {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: JWKS_FETCH_TIMEOUT_MS,
    });
  return {
    async authenticate(authorizationHeader) {
      const token = extractBearerToken(authorizationHeader);
      const payload = await verifyToken(token, keySet, config);
      return toClaims(payload, config.claimNames);
    },
  };
}

function extractBearerToken(authorizationHeader: string | undefined): string {
  const match = BEARER_TOKEN_PATTERN.exec(authorizationHeader ?? '');
  if (!match?.[1]) {
    throw new UnauthenticatedError('missing or malformed bearer token');
  }
  return match[1];
}

async function verifyToken(
  token: string,
  keySet: JWTVerifyGetKey,
  config: JwtAuthenticatorConfig,
): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, keySet, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ALLOWED_ALGORITHMS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ['exp'],
    });
    return payload;
  } catch (error) {
    throw new UnauthenticatedError(describeVerificationFailure(error));
  }
}

/** A short reason for logs and the 401. It never includes the token. */
function describeVerificationFailure(error: unknown): string {
  if (error instanceof errors.JWTClaimValidationFailed) {
    return `invalid ${error.claim} claim`;
  }
  if (error instanceof errors.JOSEError) {
    return REASON_BY_JOSE_CODE[error.code] ?? 'token verification failed';
  }
  return 'token verification failed';
}

function toClaims(payload: JWTPayload, claimNames: JwtAuthenticatorConfig['claimNames']): Claims {
  const sub = requireString(payload, 'sub');
  const role = requireRole(payload, claimNames.role);
  if (role === 'operator') {
    return { sub, role, platformId: null, vendorId: null };
  }
  const platformId = requireString(payload, claimNames.platformId);
  const vendorId = role === 'vendor_admin' ? requireString(payload, claimNames.vendorId) : null;
  return { sub, role, platformId, vendorId };
}

function requireString(payload: JWTPayload, claimName: string): string {
  const claim = payload[claimName];
  if (typeof claim !== 'string' || claim === '') {
    throw new UnauthenticatedError(`missing claim ${claimName}`);
  }
  return claim;
}

function requireRole(payload: JWTPayload, claimName: string): Role {
  const claim = requireString(payload, claimName);
  const role = ROLES.find((knownRole) => knownRole === claim);
  if (role === undefined) {
    throw new UnauthenticatedError(`missing claim ${claimName}: unknown role`);
  }
  return role;
}
