import { Injectable, Bootstrapper, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { registerConfigurationSchema } from '@spinajs/configuration';
import { EmailPasswordMailer } from '@spinajs/email';
import { IdentityRegistrar } from '@spinajs/authn/contracts';
import { AuthnMailDispatcher, PasswordMailer } from '@spinajs/authn-local';

import { USERS_ACCESS_CONFIGURATION_SCHEMA } from './authn/access-schema.js';
import { USERS_CONFIGURATION_SCHEMA } from './schemas/users.configuration.js';
import { USERS_EMAIL_DOMAINS_CONFIGURATION_SCHEMA } from './email-domains/schema.js';

import { User, USER_SECURITY_METADATA_KEYS } from './models/User.js';
import { UserMetadataBase } from './models/UserMetadata.js';
import { RBAC_USER_MODEL } from './model-token.js';
import { authnMailDispatcher } from './mail/dispatcher.js';
import { identityRegistrar } from './identity/registrar.js';

export * from './interfaces.js';
export * from './exceptions.js';
export * from './models/User.js';
export * from './models/UserMetadata.js';
export * from './migrations/index.js';
export * from './events/index.js';
export * from './actions.js';
export { globalRoleHoldersQuery, rootAuthzAdmin, userRef } from './role-assignments.js';
export * from './profile.js';
export * from './model-token.js';
export * from './load-user-as-system.js';
export { runAsSystem } from './system.js';
export { isUserUuid } from './user-uuid.js';
export * from './cli/RbacCliCommand.js';
export * from './principal/index.js';
export * from './self-relation.js';
export * from './metadata-owner-relation.js';
export * from './user-resource-adapter.js';
export * from './default-roles-check.js';
export * from './identity/index.js';
export * from './authn/index.js';
export * from './mail/check.js';
export * from './mail/dispatcher.js';
export { actorView, userView } from './hooks.js';
export type { ActorView, EmailChangeResult, UserDraft, UserView, UsersBanInput, UsersCreateData, UsersCreateInput, UsersCreateOutput, UsersEmailChangeInput, UsersMetadataSetInput, UsersPasswordExpireInput, UsersUpdateInput, UsersUserInput } from './hooks.js';
export * from './hooks/lifecycle-mail.js';
export * from './hooks/password-state.js';
export * from './email-domains/hook.js';
export * from './email-domains/schema.js';
export * from './schemas/users.configuration.js';

@Injectable(Bootstrapper)
export class RbacBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(USERS_ACCESS_CONFIGURATION_SCHEMA);
    registerConfigurationSchema(USERS_CONFIGURATION_SCHEMA);
    registerConfigurationSchema(USERS_EMAIL_DOMAINS_CONFIGURATION_SCHEMA);

    /**
     * Credential-bearing metadata never leaves the server in a dehydrated user.
     * Seeded here rather than as the field initialiser so an application can
     * append to the list without having to restate this one. De-duplicated because tests
     * run bootstrappers repeatedly against a live static.
     */
    UserMetadataBase._hiddenKeys = [...new Set([...UserMetadataBase._hiddenKeys, ...USER_SECURITY_METADATA_KEYS])];

    // Default user model class. Guarded so an application's override survives any
    // registration order — the app always uses asValue(RBAC_USER_MODEL, true).
    if (!DI.RootContainer.Cache.has(RBAC_USER_MODEL)) {
      DI.register(User).asValue(RBAC_USER_MODEL);
    }

    // authn-local mails reset and invite secrets through a PasswordMailer and registers none (email does not depend
    // on it). Bootstrappers run after the application's imports, so a mailer it registered is seen here and kept.
    if (!DI.RootContainer.hasRegistered(PasswordMailer)) {
      DI.register(EmailPasswordMailer).as(PasswordMailer);
    }

    if (!DI.RootContainer.hasRegistered(AuthnMailDispatcher)) {
      // An arrow: the container builds a function declaration with `new`, as if it were a class.
      DI.register((container: IContainer) => authnMailDispatcher(container)).as(AuthnMailDispatcher);
    }

    // A factory because bootstrappers run before the configuration loads: it yields no registrar until users.registration.enabled.
    if (!DI.RootContainer.hasRegistered(IdentityRegistrar)) {
      DI.register((container: IContainer) => identityRegistrar(container)).as(IdentityRegistrar);
    }
  }
}
