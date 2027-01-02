import 'mocha';
import { expect } from 'chai';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AuthnService, ImpersonationGuard, JwsSigner, KeyRegistry, MfaEnrolmentService, MfaPolicy, PasskeyService, PasswordService, PrincipalFactory, RoleSource, TokenService } from '@spinajs/authn/contracts';
import type { MfaStep } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
// The schemas entry, not the package root, which registers a KeyRegistry.
import { AUTHN_KEYS_CONFIGURATION_SCHEMA } from '@spinajs/authn-keys/schemas';
import { Configuration } from '@spinajs/configuration';
import { Container } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { CONTROLLED_DESCRIPTOR_SYMBOL } from '@spinajs/http';
import type { BaseController, IControllerDescriptor } from '@spinajs/http';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { AuthnActiveRoleController } from '../../src/v3/controllers/AuthnActiveRoleController.js';
import { AuthnCodeLoginController } from '../../src/v3/controllers/AuthnCodeLoginController.js';
import { AuthnImpersonationController } from '../../src/v3/controllers/AuthnImpersonationController.js';
import { AuthnJwksController } from '../../src/v3/controllers/AuthnJwksController.js';
import { AuthnKeysController } from '../../src/v3/controllers/AuthnKeysController.js';
import { AuthnMfaEnrolmentController } from '../../src/v3/controllers/AuthnMfaEnrolmentController.js';
import { AuthnPasskeyController } from '../../src/v3/controllers/AuthnPasskeyController.js';
import { AuthnPasswordController } from '../../src/v3/controllers/AuthnPasswordController.js';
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
});

describe('the policies of the shipped controllers', () => {
  it('every route has a policy or says why it is public, so authz.http.unguardedRoutes reports none', async () => {
    const open: string[] = [];
    for (const file of readdirSync(CONTROLLERS_DIR).filter((f) => f.endsWith('Controller.ts'))) {
      const module = (await import(pathToFileURL(join(CONTROLLERS_DIR, file)).href)) as Record<string, Controller>;
      const descriptor = descriptorOf(module[file.slice(0, -'.ts'.length)]);
      for (const [name, route] of descriptor.Routes) {
        if (descriptor.Policies.length === 0 && route.Policies.length === 0 && !route.Public) open.push(`${file} ${String(name)}`);
      }
    }
    expect(open).to.deep.eq([]);
  });
});
