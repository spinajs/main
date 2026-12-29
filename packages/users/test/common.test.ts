import { FrameworkConfiguration } from '@spinajs/configuration';
import chai from 'chai';
import { join, normalize, resolve } from 'path';
import _ from 'lodash';
import chaiHttp from 'chai-http';
import chaiAsPromised from 'chai-as-promised';
import chaiSubset from 'chai-subset';
import chaiLike from 'chai-like';
import chaiThings from 'chai-things';
import { DateTime } from 'luxon';
import { MigrationTransactionMode } from '@spinajs/orm';

chai.use(chaiHttp);
chai.use(chaiAsPromised);
chai.use(chaiSubset);
chai.use(chaiLike);
chai.use(chaiThings);

export const TestEventChannelName = `/topic/test-${DateTime.now().toMillis()}`;
export const TestJobChannelName = `/queue/test-${DateTime.now().toMillis()}`;
export const QUEUE_WAIT_TIME_MS = 5 * 1000;

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

export class TestConfiguration extends FrameworkConfiguration {
  private static SharedValidator?: TestConfiguration['Validator'];

  // Compiling the configuration schemas again would be half of every boot of the suite.
  protected initValidator(): void {
    if (!TestConfiguration.SharedValidator) {
      super.initValidator();
      TestConfiguration.SharedValidator = this.Validator;
    }
    this.Validator = TestConfiguration.SharedValidator;
  }

  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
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

          changePassword: {
            enabled: true,
            template: './user-change-password-template.pug',
            subject: 'Password change request',
          },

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
            attachments: [{ provider: 'fs', path: '/tmp/logo.png', name: 'logo.png', cid: 'logo' }],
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

          activated: {
            enabled: true,
            template: './user-deactivated-email-template.pug',
            subject: 'Account deactivated',
          },

          deactivated: {
            enabled: true,
            template: './user-deactivated-email-template.pug',
            subject: 'Account deactivated',
          },

          // when user is created, should he confirm email
          // if false, user is acvite at creation,
          // when true, first, user will be sent confirmation email
          confirm: {
            enabled: true,
            template: './user-confirmation-email-template.pug',
            subject: 'Account created',
          },

          passwordExpired: {
            enabled: true,
            template: './user-password-expired-template.pug',
            subject: 'Password expired',
          },

          emailChanged: {
            enabled: true,
            template: './user-email-changed-template.pug',
            subject: 'Your email address was changed',
          },

          emailChangeRequested: {
            enabled: true,
            template: './user-email-change-requested-template.pug',
            subject: 'Email change requested',
          },

          passwordWillExpire: {
            enabled: true,
            template: './user-password-will-expire-soon.pug',
            subject: 'Your password will expire soon',
          },
        },
      },
      // The root authz host of test/support/authz-host.ts: roles are GLOBAL assignments written
      // through AuthzAdmin (DbAuthzAdminBackend) into the test database.
      authz: {
        // The root model test/support/authz-host.ts registers.
        models: ['UsersTestRbacModel'],
        permissions: {
          'users:read': {},
          'users:update': {},
          'authz:assignments.manage': { types: ['project'] },
          'user:read': { types: ['user'] },
        },
        rbac: {
          roles: {
            guest: {},
            user: {},
            normal: {},
            editor: {},
            'admin.users': { assignable: false, grants: ['users:read', 'users:update', 'authz:assignments.manage'] },
            // May manage assignments and nothing else: AuthzAdmin's guard refuses it any role with more.
            assigner: { grants: ['authz:assignments.manage'] },
            'self-reader': { grants: [{ permission: 'user:read', relation: 'self' }, { permission: 'users:read', relation: 'self' }] },
            admin: { extends: ['admin.users'] },
          },
          defaultRoles: ['user'],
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
          // expiration strategy (units: minutes)
          expiration: {
            service: 'SlidingCappedExpiration',
            ttl: 120,
            maxLifetime: 1440,
          },
          cookie: {},
        },
        local: {
          // authn.local.generator is deliberately absent: the shipped default applies.
          policy: {
            rule: {
              // UNCOMMENT ONE OF BELOW OR MODIFY
              // VALIDATION RULE IS JSON SCHEMA

              // Minimum eight characters, at least one number
              pattern: '^(?=.*\\d).{8,}$',

              // Minimum eight characters, at least one letter, one number and one special character:
              // pattern: '^(?=.*[A-Za-z])(?=.*\d)(?=.*[@$!%*#?&])[A-Za-z\d@$!%*#?&]{8,}$',

              // Minimum eight characters, at least one uppercase letter, one lowercase letter and one number
              // pattern: '^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[a-zA-Z\d]{8,}$',

              // Minimum eight characters, at least one uppercase letter, one lowercase letter and one number
              // pattern: '^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$',

              type: 'string',
            },
          },

          /**
           * How long we should wait to reset password ( after this time reset token is invalid )
           */
          reset: {
            ttlSeconds: 60 * 60,
          },

          /**
           * Lifetime of the link mailed to a NEW account, in seconds.
           */
          invite: {
            ttlSeconds: 15 * 60,
          },
        },
      },

      email: {
        // The black hole sender renders no template; the shipped 'email-templates' would need a filesystem and fsService.
        templateFs: '',
        connections: [
          {
            name: 'rbac-email-connection',
            service: 'BlackHoleEmailSender',
          },
        ],
      },

      queue: {
        default: 'default-test-queue',
        routing: {
          NewUser: { connection: 'default-test-queue' },
          UserActivated: { connection: 'default-test-queue' },
          UserBanned: { connection: 'default-test-queue' },
          UserDeactivated: { connection: 'default-test-queue' },
          UserDeleted: { connection: 'default-test-queue' },
          UserLogged: { connection: 'default-test-queue' },
          UserPropertyChanged: { connection: 'default-test-queue' },
          UserUnbanned: { connection: 'default-test-queue' },
          UserPasswordChanged: { connection: 'default-test-queue' },
          UserPasswordChangeRequest: { connection: 'default-test-queue' },
          UserMetadataChange: { connection: 'default-test-queue' },
        },

        connections: [
          {
            service: 'BlackHoleQueueClient',
            name: `default-test-queue`,
          },
        ],
      },

      db: {
        DefaultConnection: 'sqlite',
        Aliases: { authz: 'default' },
        Connections: [
          // queue DB
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'queue',
            Migration: {
              Table: 'orm_migrations',
              Transaction: {
                Mode: MigrationTransactionMode.PerMigration,
              },
            },
          },

          {
            Debug: {
              Queries: true,
            },
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'sqlite',
            Migration: {
              Table: 'orm_migrations',
            },
          },
        ],
      },
    };
  }
}
