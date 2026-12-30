import { packageLibDirs } from '@spinajs/util';

/** Authentication keys (`authn.*`) come with the authn packages; users ships none. */
const usersConfig = {
  system: {
    dirs: {
      cli: [...packageLibDirs('users', 'cli')],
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
  authz: {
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
