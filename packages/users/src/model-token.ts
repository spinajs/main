import { DI, token } from '@spinajs/di';
import { User } from './models/User.js';

/** DI value-cache key holding the user model CLASS the rbac packages query with. */
export const RBAC_USER_MODEL = 'RbacUserModel';

/** {@link RBAC_USER_MODEL} as a typed token: same key, so registrations made with the string are found through it. */
export const USER_MODEL = token<typeof User>(RBAC_USER_MODEL, 'the user model class');

/**
 * The user model class the application wants the rbac packages to build queries
 * with. Defaults to the shipped {@link User}. An application substitutes its own
 * subclass (for example one carrying `@AccessResource('users')` of
 * `@spinajs/authz-orm`) with:
 *
 *   DI.register(MyUserModel).asValue(RBAC_USER_MODEL, true);
 *
 * Query enforcement keys off the class a static query was built from, which is
 * why this is a CLASS token and not another instance factory.
 */
export function userModel(): typeof User {
  return DI.get(USER_MODEL) ?? User;
}
