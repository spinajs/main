import { FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode } from '@spinajs/orm';
import chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import chaiSubset from 'chai-subset';
import { join, normalize, resolve } from 'path';

import { dropUnknownRoleRefs } from './support/shipped-config.js';

chai.use(chaiAsPromised);
chai.use(chaiSubset);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

/**
 * The role world of the admin suites as authz-rbac roles. `admin` may manage
 * assignments and holds every `users:*` permission, so it may grant any role but `superadmin` (escalation)
 * and `system` (not assignable).
 */
export const TEST_ROLES = {
  guest: {},
  user: {},
  'scoped-admin': {},
  // users:update on one's own record only: a conditional grant.
  'self-editor': { grants: [{ permission: 'users:update', relation: 'self' }] },
  // May change roles without holding users:update: a third party to a demotion.
  'role-manager': { grants: ['authz:assignments.manage'] },
  // users:update on the first administrator's record only (ADMIN_UUID of support/admin-world.ts): conditional at type level, never privileged.
  'admin-editor': { grants: [{ permission: 'users:update', on: [{ type: 'users', id: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' }] }] },
  // Reads, creates and closes accounts, without users:update (the privilege) or the right to manage assignments.
  clerk: { grants: ['users:read', 'users:create', 'users:delete'] },
  admin: { grants: ['users:read', 'users:create', 'users:update', 'users:delete', 'users:credentials', 'authz:assignments.manage'] },
  superadmin: { extends: ['admin'], grants: ['secrets:read'] },
  system: { assignable: false, extends: ['admin'] },
};

/**
 * Configuration for the admin controller suites.
 *
 * NOTE: `users.actions` is deliberately absent: 3.x reads no such key (create
 * middleware became `users.create` action hooks), and a config that still
 * declares it changes nothing — see `users-controller.test.ts`.
 */
export class TestConfiguration extends FrameworkConfiguration {
  public async load() {
    await super.load();

    // In ESM mode every built @spinajs package config fragment merges in, and their `authz.rbac` roles
    // (users' `admin` with glob grants, configuration-http's `admin.configuration`, ...) would merge
    // into this fixture's. The suites test this package against a world they define.
    this.set(['authz', 'rbac'], { roles: TEST_ROLES });
    dropUnknownRoleRefs(this);
  }

  protected onLoad(): unknown {
    return {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
          },
        ],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      users: {
        email: {
          connection: 'rbac-email-connection',
          created: {
            enabled: false,
            template: './user-creation-email-template.pug',
            subject: 'Please confirm your email',
          },
          changePassword: {
            enabled: false,
            template: './user-change-password-template.pug',
            subject: 'Password change request',
          },
          activated: {
            enabled: false,
            template: './user-activated-email-template.pug',
            subject: 'Account activated',
          },
          deactivated: {
            enabled: false,
            template: './user-deactivated-email-template.pug',
            subject: 'Account deactivated',
          },
          deleted: {
            enabled: false,
            template: './user-deleted-email-template.pug',
            subject: 'Account deleted',
          },
          restored: {
            enabled: false,
            template: './user-restored-email-template.pug',
            subject: 'Account restored',
          },
          banned: {
            enabled: false,
            template: './user-banned-email-template.pug',
            subject: 'Account banned',
          },
          unbanned: {
            enabled: false,
            template: './user-unbanned-email-template.pug',
            subject: 'Account unbanned',
          },
          passwordExpired: {
            enabled: false,
            template: './user-password-expired-template.pug',
            subject: 'Password expired',
          },
          emailChanged: {
            enabled: false,
            template: './user-email-changed-template.pug',
            subject: 'Your email address was changed',
          },
          emailChangeRequested: {
            enabled: false,
            template: './user-email-change-requested-template.pug',
            subject: 'Email change requested',
          },
          passwordWillExpire: {
            enabled: false,
            template: './user-password-will-expire-soon.pug',
            subject: 'Your password will expire soon',
          },
        },
        // mirrors what the users package ships as its default
        user: {
          profile: 'BasicProfileProvider',
        },
      },
      // A real root authz host (test/support/authz-host.ts): roles are GLOBAL assignments written through
      // AuthzAdmin (DbAuthzAdminBackend) into the test database.
      authz: {
        // The test RBAC model support/authz-host.ts registers.
        models: ['UsersHttpTestRbacModel'],
        permissions: {
          'users:read': { fields: true },
          'users:create': {},
          'users:update': { fields: true },
          'users:delete': {},
          'authz:assignments.manage': {},
          'secrets:read': {},
        },
        admin: {
          backend: 'DbAuthzAdminBackend',
          guard: {
            service: 'DefaultAdminGuard',
            privilegedPermission: 'users:update',
            protectSystemRole: true,
            preventEscalation: true,
            preventSelfLockout: true,
            preventLastPrivilegedRemoval: true,
          },
        },
      },

      authn: {
        session: {
          service: 'MemorySessionStore',
          allowMemoryStore: true,
          expiration: {
            service: 'SlidingCappedExpiration',
            ttl: 120,
            maxLifetime: 1440,
          },
          cookie: {},
        },
        local: {
          policy: {
            rule: {
              pattern: '^(?=.*\\d).{8,}$',
              type: 'string',
            },
          },
          reset: { ttlSeconds: 60 * 60 },
        },
        mfa: {
          totp: {
            issuer: 'spinajs-test',
            algorithm: 'SHA1',
            digits: 6,
            period: 30,
            window: 1,
            secretSize: 20,
          },
        },
      },

      email: {
        connections: [
          {
            name: 'rbac-email-connection',
            service: 'BlackHoleEmailSender',
          },
        ],
      },

      queue: {
        default: 'default-test-queue',
        connections: [
          {
            service: 'BlackHoleQueueClient',
            name: 'default-test-queue',
          },
        ],
      },

      db: {
        DefaultConnection: 'sqlite',
        Aliases: { authz: 'default' },
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'sqlite',
            Migration: {
              Table: 'orm_migrations',
              Transaction: {
                Mode: MigrationTransactionMode.PerMigration,
              },
            },
          },
        ],
      },
    };
  }
}
