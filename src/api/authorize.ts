import type { Role } from '../shared/identity.ts';
import type { Claims, TenantScope } from './types.ts';

export type AuthzDecision =
  | { allowed: true }
  | { allowed: false; reason: 'role' | 'tenant' | 'allowlist' };

const ALLOWED: AuthzDecision = { allowed: true };

/**
 * Decides from the token's claims alone whether the caller may use a route for the tenant in
 * the URL. It runs before validation and before any query, so a denial can't depend on whether
 * the data exists.
 */
export function authorize(
  route: { roles: readonly Role[]; tenant: TenantScope },
  claims: Claims,
  params: { platformId?: string; vendorId?: string },
  readApiPlatforms: '*' | ReadonlySet<string>,
): AuthzDecision {
  if (!route.roles.includes(claims.role)) {
    return { allowed: false, reason: 'role' };
  }
  if (claims.role === 'operator') {
    return ALLOWED;
  }
  if (!ownsTenant(route.tenant, claims, params)) {
    return { allowed: false, reason: 'tenant' };
  }
  if (readApiPlatforms !== '*' && !readApiPlatforms.has(params.platformId ?? '')) {
    return { allowed: false, reason: 'allowlist' };
  }
  return ALLOWED;
}

function ownsTenant(
  tenant: TenantScope,
  claims: Claims,
  params: { platformId?: string; vendorId?: string },
): boolean {
  const ownsPlatform = claims.platformId !== null && params.platformId === claims.platformId;
  if (claims.role === 'platform_admin') {
    return tenant !== 'none' && ownsPlatform;
  }
  const ownsVendor = claims.vendorId !== null && params.vendorId === claims.vendorId;
  return tenant === 'platform_vendor' && ownsPlatform && ownsVendor;
}
