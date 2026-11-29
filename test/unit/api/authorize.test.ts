import { describe, expect, it } from 'vitest';
import { authorize } from '../../../src/api/authorize.ts';
import type { Claims, TenantScope } from '../../../src/api/types.ts';
import type { Role } from '../../../src/shared/identity.ts';
import { OPERATOR_CLAIMS, platformAdminClaims, vendorAdminClaims } from '../../support/api.ts';

const ALL_ROLES: readonly Role[] = ['vendor_admin', 'platform_admin', 'operator'];
const OWN = { platformId: 'P1', vendorId: 'V1' };
const OTHER_PLATFORM = { platformId: 'P2', vendorId: 'V1' };
const OTHER_VENDOR = { platformId: 'P1', vendorId: 'V2' };

function decide(
  claims: Claims,
  tenant: TenantScope,
  params: object,
  allowlist: '*' | Set<string> = '*',
) {
  return authorize({ roles: ALL_ROLES, tenant }, claims, params, allowlist);
}

describe('authorize', () => {
  it('denies_a_role_the_route_does_not_allow', () => {
    const decision = authorize(
      { roles: ['operator'], tenant: 'none' },
      platformAdminClaims('P1'),
      {},
      '*',
    );

    expect(decision).toEqual({ allowed: false, reason: 'role' });
  });

  it.each<[string, Claims, TenantScope, object, boolean]>([
    ['operator, none', OPERATOR_CLAIMS, 'none', {}, true],
    ['operator, other platform', OPERATOR_CLAIMS, 'platform', OTHER_PLATFORM, true],
    ['operator, other vendor', OPERATOR_CLAIMS, 'platform_vendor', OTHER_VENDOR, true],
    ['platform admin, none', platformAdminClaims('P1'), 'none', {}, false],
    ['platform admin, own platform', platformAdminClaims('P1'), 'platform', OWN, true],
    [
      'platform admin, other platform',
      platformAdminClaims('P1'),
      'platform',
      OTHER_PLATFORM,
      false,
    ],
    [
      'platform admin, own platform any vendor',
      platformAdminClaims('P1'),
      'platform_vendor',
      OTHER_VENDOR,
      true,
    ],
    [
      'platform admin, other platform vendor',
      platformAdminClaims('P1'),
      'platform_vendor',
      OTHER_PLATFORM,
      false,
    ],
    ['vendor admin, none', vendorAdminClaims('P1', 'V1'), 'none', {}, false],
    ['vendor admin, platform scope', vendorAdminClaims('P1', 'V1'), 'platform', OWN, false],
    ['vendor admin, own vendor', vendorAdminClaims('P1', 'V1'), 'platform_vendor', OWN, true],
    [
      'vendor admin, other vendor',
      vendorAdminClaims('P1', 'V1'),
      'platform_vendor',
      OTHER_VENDOR,
      false,
    ],
    [
      'vendor admin, other platform',
      vendorAdminClaims('P1', 'V1'),
      'platform_vendor',
      OTHER_PLATFORM,
      false,
    ],
  ])('decides_%s', (_case, claims, tenant, params, allowed) => {
    const decision = decide(claims, tenant, params);

    expect(decision).toEqual(allowed ? { allowed: true } : { allowed: false, reason: 'tenant' });
  });

  it('denies_a_platform_admin_whose_token_has_no_platform', () => {
    const claims: Claims = { ...platformAdminClaims('P1'), platformId: null };

    expect(decide(claims, 'platform', {})).toEqual({ allowed: false, reason: 'tenant' });
  });

  it('denies_admins_of_platforms_outside_the_read_api_allowlist', () => {
    const decision = decide(
      platformAdminClaims('P2'),
      'platform',
      { platformId: 'P2' },
      new Set(['P1']),
    );

    expect(decision).toEqual({ allowed: false, reason: 'allowlist' });
  });

  it('allows_admins_of_allowlisted_platforms', () => {
    const decision = decide(
      platformAdminClaims('P1'),
      'platform',
      { platformId: 'P1' },
      new Set(['P1']),
    );

    expect(decision).toEqual({ allowed: true });
  });

  it('never_applies_the_allowlist_to_operators', () => {
    const decision = decide(OPERATOR_CLAIMS, 'platform', { platformId: 'P2' }, new Set(['P1']));

    expect(decision).toEqual({ allowed: true });
  });
});
