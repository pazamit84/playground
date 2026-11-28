/** The role a caller acts in, taken from its authenticated token. */
export type Role = 'platform_admin' | 'vendor_admin' | 'operator';

export const ROLES: readonly Role[] = ['platform_admin', 'vendor_admin', 'operator'];

/** An authenticated caller: the token subject and the role it acts in. */
export interface Actor {
  readonly sub: string;
  readonly role: Role;
}
