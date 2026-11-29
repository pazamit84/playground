import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
  type JWTPayload,
  SignJWT,
} from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { UnauthenticatedError } from '../../../src/api/api-error.ts';
import { createJwtAuthenticator, type JwtAuthenticatorConfig } from '../../../src/api/auth.ts';
import type { Authenticator } from '../../../src/api/types.ts';

const ISSUER = 'https://idp.example.com/';
const AUDIENCE = 'balance-service';
const CONFIG: JwtAuthenticatorConfig = {
  issuer: ISSUER,
  audience: AUDIENCE,
  jwksUrl: 'https://idp.example.com/.well-known/jwks.json',
  claimNames: { role: 'role', platformId: 'platform_id', vendorId: 'vendor_id' },
};

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

let rsaKey: KeyPair;
let ecKey: KeyPair;
let strangerKey: KeyPair;
let publicJwks: { keys: JWK[] };

beforeAll(async () => {
  rsaKey = await generateKeyPair('RS256');
  ecKey = await generateKeyPair('ES256');
  strangerKey = await generateKeyPair('RS256');
  publicJwks = {
    keys: [
      { ...(await exportJWK(rsaKey.publicKey)), kid: 'rsa', alg: 'RS256' },
      { ...(await exportJWK(ecKey.publicKey)), kid: 'ec', alg: 'ES256' },
    ],
  };
});

function authenticator(config: JwtAuthenticatorConfig = CONFIG): Authenticator {
  return createJwtAuthenticator(config, { keySet: createLocalJWKSet(publicJwks) });
}

interface TokenOptions {
  claims?: JWTPayload;
  issuer?: string;
  audience?: string;
  expiresAtSeconds?: number | null;
  algorithm?: 'RS256' | 'ES256';
  key?: KeyPair;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

async function token(options: TokenOptions = {}): Promise<string> {
  const algorithm = options.algorithm ?? 'RS256';
  const key = options.key ?? (algorithm === 'RS256' ? rsaKey : ecKey);
  const jwt = new SignJWT({ sub: 'user-1', role: 'operator', ...options.claims })
    .setProtectedHeader({ alg: algorithm, kid: algorithm === 'RS256' ? 'rsa' : 'ec' })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt();
  if (options.expiresAtSeconds !== null) {
    jwt.setExpirationTime(options.expiresAtSeconds ?? nowSeconds() + 300);
  }
  return `Bearer ${await jwt.sign(key.privateKey)}`;
}

async function rejection(header: string | undefined, config?: JwtAuthenticatorConfig) {
  const error = await authenticator(config)
    .authenticate(header)
    .catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(UnauthenticatedError);
  return error as UnauthenticatedError;
}

describe('createJwtAuthenticator: valid tokens', () => {
  it('maps_an_rs256_vendor_admin_token', async () => {
    const header = await token({
      claims: { role: 'vendor_admin', platform_id: 'P1', vendor_id: 'V1' },
    });

    expect(await authenticator().authenticate(header)).toEqual({
      sub: 'user-1',
      role: 'vendor_admin',
      platformId: 'P1',
      vendorId: 'V1',
    });
  });

  it('maps_an_es256_platform_admin_token_without_a_vendor', async () => {
    const header = await token({
      algorithm: 'ES256',
      claims: { role: 'platform_admin', platform_id: 'P1', vendor_id: 'V1' },
    });

    expect(await authenticator().authenticate(header)).toEqual({
      sub: 'user-1',
      role: 'platform_admin',
      platformId: 'P1',
      vendorId: null,
    });
  });

  it('ignores_tenant_claims_on_an_operator_token', async () => {
    const header = await token({ claims: { role: 'operator', platform_id: 'P1' } });

    expect(await authenticator().authenticate(header)).toMatchObject({
      role: 'operator',
      platformId: null,
      vendorId: null,
    });
  });

  it('accepts_a_token_that_expired_within_the_60_second_tolerance', async () => {
    const header = await token({ expiresAtSeconds: nowSeconds() - 30 });

    expect((await authenticator().authenticate(header)).role).toBe('operator');
  });

  it('reads_custom_claim_names', async () => {
    const config = { ...CONFIG, claimNames: { ...CONFIG.claimNames, role: 'https://idp/role' } };
    const header = await token({ claims: { role: undefined, 'https://idp/role': 'operator' } });

    expect((await authenticator(config).authenticate(header)).role).toBe('operator');
  });
});

describe('createJwtAuthenticator: rejected tokens', () => {
  it('rejects_another_issuer', async () => {
    const error = await rejection(await token({ issuer: 'https://evil.example.com/' }));

    expect(error.message).toBe('invalid iss claim');
  });

  it('rejects_another_audience', async () => {
    expect((await rejection(await token({ audience: 'other-service' }))).message).toBe(
      'invalid aud claim',
    );
  });

  it('rejects_a_token_expired_beyond_the_tolerance', async () => {
    const error = await rejection(await token({ expiresAtSeconds: nowSeconds() - 90 }));

    expect(error.message).toBe('token expired');
  });

  it('rejects_a_token_without_exp', async () => {
    await rejection(await token({ expiresAtSeconds: null }));
  });

  it('rejects_an_hs256_token', async () => {
    const secret = new TextEncoder().encode('a-shared-secret-of-sufficient-length!!');
    const hs256 = await new SignJWT({ role: 'operator' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('user-1')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime('5m')
      .sign(secret);

    expect((await rejection(`Bearer ${hs256}`)).message).toBe('algorithm not allowed');
  });

  it('rejects_a_token_signed_by_an_unknown_key', async () => {
    await rejection(await token({ key: strangerKey }));
  });

  it.each([undefined, 'Basic x', 'Bearer abc'])('rejects_the_header_%j', async (header) => {
    expect((await rejection(header)).message).toBe('missing or malformed bearer token');
  });

  it.each([
    ['a vendor admin without vendor_id', { role: 'vendor_admin', platform_id: 'P1' }, 'vendor_id'],
    ['a platform admin without platform_id', { role: 'platform_admin' }, 'platform_id'],
    ['an unknown role', { role: 'superuser' }, 'role'],
    ['no role', { role: undefined }, 'role'],
    ['an empty sub', { sub: '' }, 'sub'],
  ])('rejects_%s_naming_the_claim', async (_case, claims, claimName) => {
    const error = await rejection(await token({ claims }));

    expect(error.message).toContain(`missing claim ${claimName}`);
  });

  it('never_puts_the_token_in_the_message', async () => {
    const header = await token({ issuer: 'https://evil.example.com/' });

    expect((await rejection(header)).message).not.toContain(header.slice(7, 30));
  });
});
