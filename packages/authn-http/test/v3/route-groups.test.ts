import 'mocha';
import { expect } from 'chai';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AuthnService, IdentityRegistrar, ImpersonationGuard, JwsSigner, KeyRegistry, MfaEnrolmentService, MfaPolicy, PasskeyService, PasswordService, PrincipalFactory, RoleSource, TokenService } from '@spinajs/authn/contracts';
import type { MfaStep } from '@spinajs/authn/contracts';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
// The schemas entry, not the package root, which registers a KeyRegistry.
import { AUTHN_KEYS_CONFIGURATION_SCHEMA } from '@spinajs/authn-keys/schemas';
import { Configuration } from '@spinajs/configuration';
import { Container } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { CONTROLLED_DESCRIPTOR_SYMBOL, buildRoutePath } from '@spinajs/http';
import type { BaseController, IController, IControllerDescriptor, IRoute, Request } from '@spinajs/http';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { RouteOn } from '../../src/route-groups.js';
import { AuthnActiveRoleController } from '../../src/v3/controllers/AuthnActiveRoleController.js';
import { AuthnCodeLoginController } from '../../src/v3/controllers/AuthnCodeLoginController.js';
import { AuthnCredentialAdminController } from '../../src/v3/controllers/AuthnCredentialAdminController.js';
import { AuthnImpersonationController } from '../../src/v3/controllers/AuthnImpersonationController.js';
import { AuthnJwksController } from '../../src/v3/controllers/AuthnJwksController.js';
import { AuthnKeysController } from '../../src/v3/controllers/AuthnKeysController.js';
import { AuthnMfaEnrolmentController } from '../../src/v3/controllers/AuthnMfaEnrolmentController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnPasswordController } from '../../src/v3/controllers/AuthnPasswordController.js';
import { AuthnRegistrationController } from '../../src/v3/controllers/AuthnRegistrationController.js';
import { AuthnTokenRevocationController } from '../../src/v3/controllers/AuthnTokenRevocationController.js';
import { AuthnTokensController } from '../../src/v3/controllers/AuthnTokensController.js';
import { AuthnVerificationController } from '../../src/v3/controllers/AuthnVerificationController.js';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_KEYS_CONFIGURATION_SCHEMA];
const AUDIENCE = 'https://route-groups.example.test';
const CONTROLLERS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'v3', 'controllers');

type Controller = Class<BaseController>;

const descriptorOf = (controller: Controller): IControllerDescriptor => Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, controller.prototype) as IControllerDescriptor;

/** An empty container, beside the root that other suites register services in, with `authn` over the schema defaults. */
async function containerWith(authn: Record<string, unknown> = {}): Promise<IContainer> {
  const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn } });
  const config = await app.container.resolve(Configuration);
  const container = new Container();
  container.register({ SpecConfiguration: () => config }.SpecConfiguration).as(Configuration);
  return container;
}

/** Registers a service that answers as `value`, under a name of its own. */
function provide(container: IContainer, service: Class<unknown>, value: object = {}): void {
  container.register({ [`Spec${service.name}`]: () => value }[`Spec${service.name}`]).as(service);
}

/** What http asks when it lists the controllers of `container`. */
async function mounts(controller: Controller, container: IContainer): Promise<boolean> {
  return descriptorOf(controller).MountWhen!(container, await container.resolve(Configuration));
}

describe('which route groups mount', function () {
  this.timeout(20000);

  afterEach(disposeTestApps);

  const SERVICES: [Controller, Class<unknown>[]][] = [
    [AuthnActiveRoleController, [RoleSource, PrincipalFactory]],
    [AuthnImpersonationController, [ImpersonationGuard]],
    [AuthnPasswordController, [PasswordService]],
    [AuthnRegistrationController, [IdentityRegistrar]],
    [AuthnTokensController, [TokenService]],
    [AuthnTokenRevocationController, [TokenService]],
    [AuthnJwksController, [JwsSigner]],
  ];

  for (const [controller, services] of SERVICES) {
    it(`${controller.name} mounts once ${services.map((s) => s.name).join(' and ')} is registered in the container it mounts from`, async () => {
      const container = await containerWith();
      for (const service of services) {
        expect(await mounts(controller, container), `without ${service.name}`).to.eq(false);
        provide(container, service);
      }
      expect(await mounts(controller, container)).to.eq(true);
    });
  }

  it('the code routes mount for a PasswordService that sends codes, the verification routes for one with both of its methods', async () => {
    const method = async () => ({ status: 'accepted' });
    const cases: [object | null, boolean, boolean][] = [
      [null, false, false],
      [{}, false, false],
      [{ requestCode: method }, true, false],
      [{ requestVerification: method }, false, false],
      [{ requestVerification: method, redeemVerification: method }, false, true],
    ];
    for (const [service, code, verification] of cases) {
      const container = await containerWith();
      if (service) provide(container, PasswordService, service);
      const mounted = { code: await mounts(AuthnCodeLoginController, container), verification: await mounts(AuthnVerificationController, container) };
      expect(mounted, service ? Object.keys(service).join() : 'no PasswordService').to.deep.eq({ code, verification });
    }
  });

  it('the key routes mount with a KeyRegistry and an audience, the challenge audience falling back to the assertion audience as in authn-keys', async () => {
    const mounted = async (keys: Record<string, unknown>, registry = true) => {
      const container = await containerWith({ keys });
      if (registry) provide(container, KeyRegistry);
      return mounts(AuthnKeysController, container);
    };
    expect(await mounted({}), 'no audience').to.eq(false);
    expect(await mounted({ challenge: { audience: null }, assertion: { audience: null } }), 'null audiences').to.eq(false);
    expect(await mounted({ assertion: { audience: AUDIENCE } }), 'assertion.audience').to.eq(true);
    expect(await mounted({ challenge: { audience: AUDIENCE } }), 'challenge.audience').to.eq(true);
    expect(await mounted({ challenge: { audience: AUDIENCE } }, false), 'no KeyRegistry').to.eq(false);
  });

  it('the schema refuses an audience that is empty or no string, and an MFA key that is empty or not 32 bytes', async () => {
    const paths = await configurationViolations({ schemas: SCHEMAS, config: { authn: { keys: { challenge: { audience: '' }, assertion: { audience: { url: AUDIENCE } } } } } });
    expect(paths).to.include.members(['authn.keys.challenge.audience', 'authn.keys.assertion.audience']);
    for (const secret of ['', 'ab'.repeat(8)]) {
      expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { mfa: { encryptionKey: { secret } } } } }), JSON.stringify(secret)).to.include('authn.mfa.encryptionKey.secret');
    }
  });

  it('the MFA enrolment routes ask the registered MfaEnrolmentService over the steps of the policy authn.mfa.policy.service names', async () => {
    const step = { name: 'totp' } as MfaStep;
    class RouteGroupsMfaPolicy {
      required = async () => [];
      steps = async () => new Map([['totp', step]]);
    }
    const container = await containerWith({ mfa: { policy: { service: 'RouteGroupsMfaPolicy' } } });
    // A class that only bears the name of the TOTP service does not count.
    container.register({ TotpService: class {} }.TotpService).asSelf();
    expect(await mounts(AuthnMfaEnrolmentController, container), 'no MfaEnrolmentService, and a policy service nobody registered').to.eq(false);

    container.register(RouteGroupsMfaPolicy).as(MfaPolicy);
    const seen: MfaStep[][] = [];
    let on = false;
    provide(container, MfaEnrolmentService, { enabled: (steps: Iterable<MfaStep>) => (seen.push([...steps]), on) });
    expect(await mounts(AuthnMfaEnrolmentController, container)).to.eq(false);
    on = true;
    expect(await mounts(AuthnMfaEnrolmentController, container)).to.eq(true);
    expect(seen).to.deep.eq([[step], [step]]);
  });

  it('the passkey routes mount with a PasskeyService and a strategy for webauthn credentials', async () => {
    const mounted = async (kinds: string[], passkeys = true) => {
      const container = await containerWith();
      provide(container, AuthnService, { strategies: () => [{ kinds: ['password'] }, { kinds }] });
      if (passkeys) provide(container, PasskeyService);
      return mounts(AuthnPasskeyController, container);
    };
    expect(await mounted(['webauthn'], false), 'no PasskeyService').to.eq(false);
    expect(await mounted(['bearer']), 'no webauthn strategy').to.eq(false);
    expect(await mounted(['webauthn'])).to.eq(true);
  });

  it('the credential admin routes mount with a CredentialAdminRule class registered as an ActionHook', async () => {
    class SpecRule extends CredentialAdminRule {
      async allowed(): Promise<CredentialAdminVerdict> {
        return { ok: false, code: 'forbidden' };
      }
    }
    class OtherHook extends ActionHook {
      readonly actions = ['authn.admin.credentials'] as const;
    }
    const container = await containerWith();
    expect(await mounts(AuthnCredentialAdminController, container), 'no rule').to.eq(false);
    container.register(OtherHook).as(ActionHook);
    container.register(() => new SpecRule()).as(ActionHook);
    expect(await mounts(AuthnCredentialAdminController, container), 'another hook, and a rule only a factory names').to.eq(false);
    container.register(SpecRule).as(ActionHook);
    expect(await mounts(AuthnCredentialAdminController, container)).to.eq(true);
  });
});

describe('the routes of a mounted controller that are asked per request', function () {
  this.timeout(20000);

  afterEach(disposeTestApps);

  /** Runs the RouteOn of the first group of `policies` as http builds it: `null` when it passes, else its error. */
  async function refusal(policies: IControllerDescriptor['Policies'], container: IContainer): Promise<{ name: string; message: string } | null> {
    const [{ Type, Options }] = policies[0];
    expect(Type, 'the first policy of the group').to.eq(RouteOn);
    const policy = await container.resolve(RouteOn, Options);
    return policy.execute({} as Request, {} as IRoute, {} as IController).then(
      () => null,
      (err: Error) => ({ name: err.constructor.name, message: err.message }),
    );
  }

  const NO_ROUTE = { name: 'ResourceNotFound', message: 'Route not found' };

  it('registration follows its registrar factory on every request: users.registration.enabled can change while the app runs', async () => {
    const container = await containerWith();
    let registrar: object | null = null;
    container.register({ SpecRegistrar: () => registrar }.SpecRegistrar).as(IdentityRegistrar);
    const { Policies } = descriptorOf(AuthnRegistrationController);
    expect(Policies, 'a second group would be ORed with it').to.have.length(1);

    expect(await refusal(Policies, container)).to.deep.eq(NO_ROUTE);
    registrar = {};
    expect(await refusal(Policies, container)).to.eq(null);
    registrar = null;
    expect(await refusal(Policies, container)).to.deep.eq(NO_ROUTE);
  });

  it('each credential admin route needs its own service, before the session policies of its group', async () => {
    const container = await containerWith();
    const routes = descriptorOf(AuthnCredentialAdminController).Routes;
    const policiesOf = (name: string) => routes.get(name)!.Policies;
    for (const name of ['passwordReset', 'mfaReset', 'tokens']) {
      expect(policiesOf(name), name).to.have.length(1);
      expect(await refusal(policiesOf(name), container), name).to.deep.eq(NO_ROUTE);
    }

    provide(container, PasswordService);
    expect(await refusal(policiesOf('passwordReset'), container)).to.eq(null);
    expect(await refusal(policiesOf('tokens'), container), 'the condition of one route is not asked for another').to.deep.eq(NO_ROUTE);
    provide(container, TokenService);
    expect(await refusal(policiesOf('tokens'), container)).to.eq(null);
  });
});

describe('the routes of the shipped controllers', () => {
  let controllers: Controller[];

  before(async () => {
    const files = readdirSync(CONTROLLERS_DIR).filter((f) => f.endsWith('Controller.ts'));
    const modules = await Promise.all(files.map(async (file) => (await import(pathToFileURL(join(CONTROLLERS_DIR, file)).href)) as Record<string, Controller>));
    controllers = modules.map((module, i) => module[files[i].slice(0, -'.ts'.length)]);
  });

  it('every route has a policy or says why it is public, so authz.http.unguardedRoutes reports none', () => {
    const open: string[] = [];
    for (const controller of controllers) {
      const descriptor = descriptorOf(controller);
      for (const [name, route] of descriptor.Routes) {
        if (descriptor.Policies.length === 0 && route.Policies.length === 0 && !route.Public) open.push(`${controller.name} ${String(name)}`);
      }
    }
    expect(open).to.deep.eq([]);
  });

  it('no two of them have one method and path; express matches `:a` and `:b` alike', () => {
    const shapes = controllers.flatMap((controller) => {
      const { BasePath, Routes } = descriptorOf(controller);
      return [...Routes.values()].map((route) => `${String(route.Type).toUpperCase()} ${buildRoutePath(BasePath || controller.name.toLowerCase(), route)}`.replace(/:\w+/g, ':param'));
    });
    expect(shapes).to.include('DELETE /user/tokens/:param');
    expect(shapes.filter((shape, i) => shapes.indexOf(shape) !== i)).to.deep.eq([]);
  });
});
