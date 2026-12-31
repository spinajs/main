import { AutoinjectService, Config } from '@spinajs/configuration';
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
import { UserProfileProvider, userModel } from '@spinajs/users';
import { AuthzDomains, authzStorage, filterObject } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Access, CurrentPrincipal, decisionFields } from '@spinajs/authz-http';

import { answeredFields, userRowFor } from '../../../services/users-access.js';

/**
 * User profile management (admin).
 * Provides administrative access to user profile data via the configured UserProfileProvider.
 * The route sits on `@Access('users:read')`, decided on the addressed user's row.
 * @tags Admin Users
 */
@BasePath('users/profile')
export class Profile extends BaseController {
  // NOTE: the provider is configured at `users.user.profile` ( see the users
  // package config ). Pointing at the unprefixed `user.profile` resolved
  // nothing — AutoinjectService only warns on a missing path, so the field
  // stayed undefined and every request died with
  // "Cannot read properties of undefined (reading 'retrieve')".
  @AutoinjectService('users.user.profile')
  protected ProfileService: UserProfileProvider;

  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  /**
   * Get user profile by login (admin)
   * Retrieves extended profile data for the specified user via the configured UserProfileProvider.
   * The shape of the returned profile depends on the active provider implementation.
   * A field the caller's `users:read` grant hides from the user record (`!Email`) is hidden under `User` too.
   * A login or an email address finds a user only when the caller's `users:read` grant reads that field (`Login` or
   * `User.Login`, `Email` or `User.Email`); otherwise the answer is the one for a missing user.
   * @security cookieAuth
   * @param login User login name (a uuid or an email address is accepted too)
   * @returns {IUserProfile} User profile data as returned by the configured UserProfileProvider
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:read` on this user
   * @response 404 User not found
   */
  @Get(':login')
  @Access('users:read', { fields: 'filter' })
  public async getUserProfile(@CurrentPrincipal() caller: Principal, @Param() login: string) {
    const answered = answeredFields(this.Authz, this.Domains);
    // The profile holds the user's fields under `User`, so a grant may name either path. A uuid is always taken, as
    // `GET /users/:user` takes it from the same callers.
    const columns = (['Uuid', 'Login', 'Email'] as const).filter((c) => c === 'Uuid' || answered.allows(c) || answered.allows(`User.${c}`));

    // The provider gets the row the decision was made on, not the identifier, so it cannot read another one.
    // Looked up column by column (never by internal Id), so an all-digit login stays reachable and
    // an account whose login equals another's email resolves the same way on every request.
    const user = await userRowFor(caller, 'users:read', async () => {
      // spinajs-orm-ignore ORM102: at most three lookups, one per identifier column
      for (const column of columns) {
        const found = await userModel().query().where(column, login).populate('Metadata').first();
        if (found && !found.DeletedAt) {
          return found;
        }
      }
      return undefined;
    });

    // NOTE: awaited. Handing the pending promise to `Ok` serialized as an
    // empty object for every client that got JSON back.
    const profile = await this.ProfileService.retrieve(user);

    // A grant names the user's own fields (`!Email`), and here the user sits under `User`. `fields: 'filter'` still
    // applies the grant to the whole answer, so this can only take fields away.
    const { read } = decisionFields(this.Authz, this.Domains, authzStorage().getStore()?.AuthzDecision);
    const ofUser = read.map((glob) => (glob.startsWith('!') ? `!User.${glob.slice(1)}` : `User.${glob}`));
    return new Ok(filterObject(['*', ...ofUser], profile));
  }
}
