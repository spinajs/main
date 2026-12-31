import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import chai from 'chai';
import chaiHttp from 'chai-http';
import { Bootstrapper, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode, Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { FILE_PROVIDER_INSTANCES, fsService } from '@spinajs/fs';
import type { fs } from '@spinajs/fs';
import { ActionHook } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';
import { BaseController, Controllers, HttpServer, RouteMiddleware } from '@spinajs/http';
import type { IMiddlewareContext, IRouteOutcome, Request } from '@spinajs/http';
import { AuthorizationModel, ScopeAttributeStore, WritableScopeAttributeStore } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { AbacModel, ConfigPolicyStore } from '@spinajs/authz-abac';
import { PrincipalSource } from '@spinajs/authz-http';
// Importing authz-orm also registers the list helpers and the ancestor table maintenance (QueryMiddleware).
import { DbScopeAttributeStore } from '@spinajs/authz-orm';
import { testHost, userPrincipal } from '@spinajs/authz-testing';
import { finishContractTesting, installContractTesting, manifestOfFragments } from '@spinajs/testing';
import type { ContractTestingHandle } from '@spinajs/testing';
import { InvitationMailer, VerifiedEmailSource } from '@spinajs/teams';
import type { InvitationMail } from '@spinajs/teams';

import { TEAMS_HTTP_CONTROLLERS } from '../../src/controller-list.js';

chai.use(chaiHttp);

export const USER_HEADER = 'x-user';
export const EMAIL_HEADER = 'x-user-email';
/** `x-ceiling: <type>:<id>` limits the principal to that resource, as a scoped token does. */
export const CEILING_HEADER = 'x-ceiling';

const INVITATION_SECRET = 'teams-http-test-invitation-secret-0123456789abcdef';
const LINK_SECRET = 'teams-http-test-link-secret-0123456789abcdef';

/**
 * `x-user: <id>` is the authenticated `user:<id>`; `x-user-email` gives it a verified email in the
 * attributes L14's default VerifiedEmailSource reads. Without `x-user` this source yields nothing.
 */
class HeaderPrincipalSource extends PrincipalSource {
  public readonly name = 'teams-http-test';
  public readonly order = 0;

  public async authenticate(req: Request): Promise<Principal | null> {
    const id = req.headers[USER_HEADER];
    if (typeof id !== 'string' || id.length === 0) return null;
    const email = req.headers[EMAIL_HEADER];
    const attributes = typeof email === 'string' && email.length > 0 ? { attributes: { email, emailVerified: true } } : {};
    const [type, limit] = String(req.headers[CEILING_HEADER] ?? '').split(':');
    return userPrincipal(id, { ...attributes, ...(type && limit ? { ceiling: { resources: [{ type, id: limit }] } } : {}) });
  }
}

/** On every route, as an audit trail or an idempotent route is: keeps the outcome of the last request, and throws `refuseWith` before the action. */
export class RouteProbe extends RouteMiddleware {
  public static outcome: IRouteOutcome | undefined;
  public static refuseWith: Error | undefined;

  public override async onAround(_ctx: IMiddlewareContext, proceed: () => Promise<IRouteOutcome>): Promise<void> {
    RouteProbe.outcome = undefined;
    if (RouteProbe.refuseWith) throw RouteProbe.refuseWith;
    RouteProbe.outcome = await proceed();
  }
}

/** Refuses a grant of `test.frozen` and crashes on one of `test.crashing`. */
class RoleGrantHook extends ActionHook<'authz.admin.command'> {
  public readonly actions = ['authz.admin.command'] as const;

  public before(ctx: BeforeContext<'authz.admin.command'>): void {
    const { command } = ctx.input;
    if (command.kind !== 'assignment.grant') return;
    if (command.role === 'test.frozen') ctx.refuse('frozen');
    if (command.role === 'test.crashing') throw new Error('test: the hook crashed');
  }
}

/** Keeps invitation mail off the wire; the cases read the mails, tokens included. */
export class RecordingInvitationMailer extends InvitationMailer {
  public static readonly sent: InvitationMail[] = [];

  public async send(mail: InvitationMail): Promise<void> {
    RecordingInvitationMailer.sent.push(mail);
  }
}

/** What an app registers (teams ships none); the same rule as L14's test AttributesEmailSource. */
class AttributesEmailSource extends VerifiedEmailSource {
  public async verifiedEmail(principal: Principal): Promise<string | undefined> {
    const a = principal.attributes ?? {};
    return a.emailVerified === true && typeof a.email === 'string' ? a.email : undefined;
  }
}

/**
 * The package defaults of every installed @spinajs package, as an app loads them, with this test's
 * database and secrets. `test.platform` at $global is how a case gets a user who may create root teams.
 */
class TeamsHttpTestConfiguration extends FrameworkConfiguration {
  /** Set by startTeamsApp({ tenancy: true }) before the configuration resolves. */
  public static tenancy = false;

  public async load(): Promise<void> {
    await super.load();
    // Set after the defaults merged: they list the controller dirs of every installed package.
    this.set(['system', 'dirs', 'controllers'], []);
    this.set(['http', 'port'], 0);
    this.set(['http', 'routes', 'middlewares'], [...(this.get<unknown[]>(['http', 'routes', 'middlewares']) ?? []), 'RouteProbe']);
    const providers = (this.get<{ name?: string }[]>(['fs', 'providers']) ?? []).filter((p) => p.name !== '__fs_controller_cache__');
    this.set(['fs', 'providers'], [...providers, { service: 'fsNative', name: '__fs_controller_cache__', basePath: join(tmpdir(), 'spinajs-teams-http-test-cache') }]);
    // The env authz-orm's runtime guard reads: 'test' makes an unscoped multi-row select throw.
    this.set(['process', 'env', 'APP_ENV'], 'test');
    // Only the teams fragment's roles and test.platform: other installed packages ship roles over permissions their
    // resource adapters declare (users: user:impersonate), this app loads none of them, and the engine refuses to
    // boot on an unknown permission, or on a service role, a ladder or a kept holder (tenancy-orm: tenant.*) naming a
    // dropped role.
    const roles = this.get<Record<string, unknown>>(['authz', 'rbac', 'roles']) ?? {};
    const kept = (name: string) => (TeamsHttpTestConfiguration.tenancy ? /^(team|group|test|tenant)\./ : /^(team|group|test)\./).test(name);
    this.set(['authz', 'rbac', 'roles'], Object.fromEntries(Object.entries(roles).filter(([name]) => kept(name))));
    const ladders = this.get<Record<string, { roles: string[] }>>(['authz', 'rbac', 'ladders']) ?? {};
    this.set(['authz', 'rbac', 'ladders'], Object.fromEntries(Object.entries(ladders).filter(([, ladder]) => ladder.roles.every(kept))));
    const holders = this.get<{ role: string }[]>(['authz', 'admin', 'guard', 'keepHolders']) ?? [];
    this.set(['authz', 'admin', 'guard', 'keepHolders'], holders.filter((h) => kept(h.role)));
    this.set(['authz', 'rbac', 'serviceRoles'], {});
    // Installed packages declare list permissions over types this app has no @AccessResource model for
    // (configuration:read), and boot rule 12 refuses them; only the team and group lists stay on.
    for (const [name, def] of Object.entries(this.get<Record<string, unknown>>(['authz', 'permissions']) ?? {})) {
      if (/^(team|group):/.test(name)) continue;
      if (typeof def === 'object' && def !== null && (def as { list?: unknown }).list === true) this.set(['authz', 'permissions', name, 'list'], false);
    }
    if (TeamsHttpTestConfiguration.tenancy) {
      this.set(['teams', 'tenancy'], true);
      // The tenant table, so a tenant created over HTTP is one the admin routes find; startTeamsApp provisions acme and globex.
      this.set(['tenancy', 'registry'], 'DbTenantRegistry');
      this.set(['tenancy', 'http', 'resolvers'], ['header']);
      this.set(['db', 'Aliases', 'tenancy'], 'default');
      // The platform operator of tenancy-http's admin routes (docs/tenancy-http/05-admin-routes.md).
      this.set(['authz', 'rbac', 'roles', 'test.operator'], {
        scopeTypes: ['$global'],
        grants: ['tenant:read', 'tenant:create', 'tenant:suspend', 'tenant:resume', 'tenant:migrate', 'tenant:export', 'tenant:delete', 'tenant:settings.manage'],
      });
      this.set(['authz', 'rbac', 'roles', 'test.tenant-reader'], { scopeTypes: ['$global'], grants: ['tenant:read'] });
      this.set(['authz', 'rbac', 'roles', 'test.tenant-auditor'], { scopeTypes: ['tenant'], grants: ['tenant:read'] });
      this.set(['authz', 'rbac', 'roles', 'test.tenant-adder'], { scopeTypes: ['tenant'], grants: ['tenant:members.add'] });
      // First among the global route middlewares: the scope must exist before any other beforePolicy middleware.
      this.set(['http', 'routes', 'middlewares'], ['TenantMiddleware', ...(this.get<unknown[]>(['http', 'routes', 'middlewares']) ?? [])]);
    }
  }

  protected onLoad(): unknown {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      authz: {
        // AuthzAdmin checks it for the SYSTEM seeds at $global and at an org; the teams fragment maps only team and group scopes.
        permissions: { 'authz:assignments.manage': { types: ['authz', 'org'] } },
        admin: {
          backend: 'DbAuthzAdminBackend',
          guard: { service: 'DefaultAdminGuard', privilegedPermission: 'authz:assignments.manage', protectSystemRole: true, preventEscalation: true, preventSelfLockout: true, preventLastPrivilegedRemoval: true },
        },
        rbac: {
          stores: { roles: ['ConfigRoleStore'], assignments: ['DbAssignmentStore'] },
          links: { secret: LINK_SECRET },
          roles: {
            'test.platform': { grants: ['team:create'], scopeTypes: ['$global'] },
            'test.reader': { grants: ['team:read', 'team:update', 'team:archive'] },
            'test.barred': { deny: true, grants: ['team:read'] },
            // For RoleGrantHook.
            'test.frozen': { grants: ['team:read'], scopeTypes: ['team'] },
            'test.crashing': { grants: ['team:read'], scopeTypes: ['team'] },
          },
        },
      },
      teams: { invitations: { secret: INVITATION_SECRET } },
      queue: { default: 'teams-http-test-queue', connections: [{ service: 'BlackHoleQueueClient', name: 'teams-http-test-queue' }] },
      db: {
        DefaultConnection: 'sqlite',
        Aliases: { authz: 'default' },
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'sqlite',
            Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
          },
        ],
      },
    };
  }
}

const FRAGMENT = fileURLToPath(new URL('../../lib/manifest.fragment.json', import.meta.url));

let contract: ContractTestingHandle | undefined;

let running: { readonly server: HttpServer; readonly port: number } | undefined;

/**
 * Boots one http server for the whole run: real root authz (RBAC with config roles, assignments in
 * SQLite, DbAuthzAdminBackend, authz-orm list helpers), L14's services, fragment and migrations,
 * every teams-http controller, and the `x-user` principal source. Started and stopped by test/hooks.ts.
 */
export async function startTeamsApp(options: { readonly tenancy?: boolean } = {}): Promise<number> {
  if (running) return running.port;
  if (options.tenancy === true) {
    TeamsHttpTestConfiguration.tenancy = true;
    // The bridges register the tenant models, the root scope and TenantMiddleware at import, before anything resolves.
    await import('@spinajs/tenancy-orm');
    await import('@spinajs/tenancy-orm/teams');
    await import('@spinajs/tenancy-http');
    await import('../../src/tenancy.js');
  }

  DI.register(TeamsHttpTestConfiguration).as(Configuration);
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  DI.register(HeaderPrincipalSource).as(PrincipalSource);
  DI.register(RecordingInvitationMailer).as(InvitationMailer);
  DI.register(AttributesEmailSource).as(VerifiedEmailSource);
  DI.register(RouteProbe).as(RouteMiddleware);
  DI.register(RoleGrantHook).as(ActionHook);

  for (const b of (await DI.resolve(Array.ofType(Bootstrapper))) as Bootstrapper[]) {
    await b.bootstrap();
  }
  const config = (await DI.resolve(Configuration)) as Configuration;
  contract = await installContractTesting({ manifest: await manifestOfFragments([FRAGMENT]) });
  contract.register(DI.RootContainer);
  contract.enable(config);
  // Before anything resolves the root AuthzService, whose boot reads the models and stores registered here.
  const root = DI.RootContainer;
  const attributes = new DbScopeAttributeStore();
  root.register(testHost.instance(attributes)).as(ScopeAttributeStore);
  root.register(testHost.instance(attributes)).as(WritableScopeAttributeStore);
  const abac = new AbacModel({ stores: [new ConfigPolicyStore(config.get<unknown[]>(['authz', 'abac', 'policies'], []))] });
  // AbacModel's init registers its contributor; RbacModel is built by DI and wires its stores and services into root.
  root.register(testHost.named(abac.name, testHost.instance(abac))).as(AuthorizationModel);
  config.set(['authz', 'models'], [abac.name, 'RbacModel']);
  await DI.resolve(fsService);
  await migrateTestDatabase();
  if (TeamsHttpTestConfiguration.tenancy) {
    const { TenantLifecycle } = await import('@spinajs/tenancy-orm');
    const lifecycle = await DI.resolve(TenantLifecycle);
    for (const id of ['acme', 'globex']) await lifecycle.provision({ id, slug: id, name: id, domains: [] });
  }

  for (const c of TEAMS_HTTP_CONTROLLERS) DI.register(c as Class<BaseController>).as(BaseController);
  await DI.resolve(Controllers);
  const server = (await DI.resolve(HttpServer)) as HttpServer;
  await server.start();

  running = { server, port: (server.Server.address() as AddressInfo).port };
  return running.port;
}

async function teardown(): Promise<void> {
  if (!running) return;
  const { server } = running;
  running = undefined;
  await server.stop();
  await ((await DI.resolve(Orm)) as Orm).dispose();
  // fsTemp's cleanup interval would keep the mocha process alive after the last suite.
  for (const provider of DI.get<Map<string, fs>>(FILE_PROVIDER_INSTANCES)?.values() ?? []) await provider.dispose();
}

/** Stops the app; a failing teardown step still reports the contract violations. */
export async function stopTeamsApp(): Promise<void> {
  const finished = contract;
  contract = undefined;
  await finishContractTesting(teardown, finished);
}

export function appPort(): number {
  if (!running) throw new Error('teams-http test app is not running (test/hooks.ts starts it)');
  return running.port;
}
