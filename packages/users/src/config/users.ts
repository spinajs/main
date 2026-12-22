import { join, normalize, resolve } from 'path';

function dir(path: string) {
  return [
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), 'node_modules', '@spinajs', 'users', 'lib', path))),

    // one up if we run from app or build folder
    resolve(normalize(join(process.env.WORKSPACE_ROOT_PATH ?? process.cwd(), '../', 'node_modules', '@spinajs', 'users', 'lib', path))),
  ];
}

/**
 * Identity keys only (`users.*`) and the roles over users' own resource types. Authentication keys (`authn.*`) come with
 * the authn packages; users ships none.
 */
const usersConfig = {
  system: {
    dirs: {
      cli: [...dir('cli')],
    },
  },
  queue: {
    routing: {
      UserActivated: { connection: 'rbac-user-empty-queue' },
      UserBanned: { connection: 'rbac-user-empty-queue' },
      UserDeactivated: { connection: 'rbac-user-empty-queue' },
      UserDeleted: { connection: 'rbac-user-empty-queue' },
      UserRestored: { connection: 'rbac-user-empty-queue' },
      UserLogged: { connection: 'rbac-user-empty-queue' },
      UserUnbanned: { connection: 'rbac-user-empty-queue' },
      UserPasswordChanged: { connection: 'rbac-user-empty-queue' },
      UserPasswordChangeRequest: { connection: 'rbac-user-empty-queue' },
      UserImpersonationStarted: { connection: 'rbac-user-empty-queue' },
      UserImpersonationEnded: { connection: 'rbac-user-empty-queue' },
    },

    // by default all events from rbac module are routed to rbac-user-empty-queue
    // and is using empty sink ( no events are sent )
    connections: [
      {
        name: 'rbac-user-empty-queue',
        service: 'BlackHoleQueueClient',
        defaultQueueChannel: 'rbac-jobs',
        defaultTopicChannel: 'rbac-events',
      },
    ],
  },
  users: {
    email: {
      connection: 'rbac-email-connection',

      // when user is created & activated should he receive email
      created: {
        enabled: true,
        template: './user-creation-email-template.pug',
        subject: 'Please confirm your email',
      },

      banned: {
        enabled: true,
        template: './user-banned-email-template.pug',
        subject: 'Account banned',
      },

      unbanned: {
        enabled: true,
        template: './user-unbanned-email-template.pug',
        subject: 'Account unbanned',
      },

      deleted: {
        enabled: true,
        template: './user-deleted-email-template.pug',
        subject: 'Account deleted',
      },

      restored: {
        enabled: true,
        template: './user-restored-email-template.pug',
        subject: 'Account restored',
      },

      deactivated: {
        enabled: true,
        template: './user-deactivated-email-template.pug',
        subject: 'Account deactivated',
      },

      passwordExpired: {
        enabled: true,
        template: './user-password-expired-template.pug',
        subject: 'Password expired',
      },

      passwordWillExpire: {
        enabled: true,
        template: './user-password-will-expire-soon.pug',
        subject: 'Your password will expire soon',
      },

      // sent to the old address
      emailChanged: {
        enabled: true,
        template: './user-email-changed-template.pug',
        subject: 'Your email address was changed',
      },

      // sent to the current address
      emailChangeRequested: {
        enabled: true,
        template: './user-email-change-requested-template.pug',
        subject: 'Email change requested',
      },

      activated: {
        enabled: true,
        template: './user-activated-email-template.pug',
        subject: 'Account activated',
      },

      // when user is created, should he confirm email
      // if false, user is acvite at creation,
      // when true, first, user will be sent confirmation email
      confirm: {
        enabled: true,
        template: './user-confirmation-email-template.pug',
        subject: 'Account created',
      },
    },

    user: {
      profile: 'BasicProfileProvider',
    },

    // Self-service registration (POST /auth/register): off unless enabled. activate: false leaves the new account inactive
    // until an administrator activates it.
    registration: {
      enabled: false,
      activate: true,
    },

    emailDomains: {
      apply: { registration: true, usersCreate: true, emailChange: true },
    },
  },
  authz: {
    credentials: {
      permission: 'users:credentials',
    },
    rbac: {
      // No defaultRoles or anonymousRoles here: create() gives new users authz.rbac.defaultRoles, none unless the application sets it.
      //
      // The grants lists are concatenated with the application's too: it can add grants to these roles, not remove them.
      roles: {
        guest: {
          // An account holding guest and user reads only Login (check and summary) until RFC C3-1 unions same-condition grants.
          grants: [{ permission: 'user:read', relation: 'self', fields: { read: ['Login'] } }],
        },
        user: {
          grants: [
            { permission: 'user:read', relation: 'self', fields: { read: ['Email', 'Login'] } },
            { permission: 'user:update', relation: 'self', fields: { write: ['Email', 'Login', 'Password'] } },
            { permission: 'user.metadata:*', relation: 'owner' },
          ],
        },
        'admin.users': {
          assignable: false,
          // user:read and user:update: an actor must hold every right of the account it acts on, and the user role holds both on its own row.
          grants: ['users:*', 'user:read', 'user:update', 'user.metadata:*'],
        },
        admin: {
          extends: ['admin.users'],
          grants: ['user:impersonate'],
        },
      },
    },
  },
};

export default usersConfig;
