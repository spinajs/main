import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { IdentityStore, PasswordCredentialStore, PasswordService, SessionIssuer } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryPasswordCredentialStore, MemorySessionIssuer } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import '../../src/service.js';
import { AuthnMailDispatcher } from '../../src/mail/contracts.js';
import { AuthnMailRequests } from '../../src/mail/requests.js';
import { InlineAuthnMailDispatcher } from '../../src/mail/inline.js';
import { QueueAuthnMailDispatcher } from '../../src/queue/index.js';
import { AUTHN_LOCAL_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { RecordingDispatcher, setup } from './support.js';

const ROUTE = 'queue.routing.AuthnMailJob';

/** `authn.local.mail.delivery` and a queue whose AuthnMailJob goes to `connection`, which `service` implements (null: no such connection). */
const config = (delivery: string | undefined, service: string | null = 'StompQueueClient', routing: unknown = { connection: 'authn-mail' }) => ({
  authn: { local: delivery ? { mail: { delivery } } : {} },
  queue: {
    default: 'app-queue',
    routing: routing ? { AuthnMailJob: routing } : {},
    connections: [{ name: 'app-queue', service: 'StompQueueClient' }, ...(service ? [{ name: 'authn-mail', service }] : [])],
  },
});

const boot = (values: Record<string, unknown>, env = 'test') =>
  createTestApp({
    scope: 'child',
    bootstrap: false,
    env,
    schemas: [AUTHN_LOCAL_CONFIGURATION_SCHEMA],
    config: values,
    register: (c) => {
      c.register(FakeIdentityStore).as(IdentityStore);
      c.register(MemoryPasswordCredentialStore).as(PasswordCredentialStore);
      c.register(MemorySessionIssuer).as(SessionIssuer);
    },
  });

/** What `AuthnMailRequests` hands its requests to. */
class Requests extends AuthnMailRequests {
  public readonly chosen = (): AuthnMailDispatcher => this.Dispatcher;
}

async function chosen(values: Record<string, unknown>, env?: string): Promise<AuthnMailDispatcher> {
  const app = await boot(values, env);
  return (await app.resolve(Requests)).chosen();
}

const errorOf = (work: Promise<unknown>): Promise<unknown> => work.then(() => null, (err: unknown) => err);

describe('authn.local.mail.delivery names the dispatcher', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  it('takes the registered class of that name', async () => {
    expect(await chosen(config('InlineAuthnMailDispatcher'))).to.be.instanceOf(InlineAuthnMailDispatcher);
    expect(await chosen(config('QueueAuthnMailDispatcher'))).to.be.instanceOf(QueueAuthnMailDispatcher);
  });

  it('unset: inline without the queue entry', async () => {
    DI.unregister(AuthnMailDispatcher, QueueAuthnMailDispatcher);
    try {
      expect(await chosen(config(undefined, 'BlackHoleQueueClient'), 'production')).to.be.instanceOf(InlineAuthnMailDispatcher);
    } finally {
      DI.register(QueueAuthnMailDispatcher).as(AuthnMailDispatcher);
    }
  });

  it('unset: the queue once its entry is imported, which needs a connection that delivers in production', async () => {
    expect(await chosen(config(undefined), 'production')).to.be.instanceOf(QueueAuthnMailDispatcher);
    const err = await errorOf((await boot(config(undefined, 'BlackHoleQueueClient'), 'production')).resolve<PasswordService>(PasswordService));
    expect(err).to.be.instanceOf(InvalidOption);
    expect((err as Error).message).to.contain(ROUTE);
  });

  it('unset beside a dispatcher of the app: the password service asks for its name', async () => {
    const err = await errorOf(setup({ local: { mail: {} } }, RecordingDispatcher));
    expect(err).to.be.instanceOf(InvalidOption);
    expect((err as Error).message).to.contain('authn.local.mail.delivery').and.contain('RecordingDispatcher');
  });

  it('a name nobody registered stops the password service and lists the registered ones', async () => {
    const app = await boot(config('queue'));
    const err = await errorOf(app.resolve<PasswordService>(PasswordService));
    expect(err).to.be.instanceOf(InvalidOption);
    expect((err as Error).message).to.contain('authn.local.mail.delivery').and.contain('InlineAuthnMailDispatcher').and.contain('QueueAuthnMailDispatcher');
  });

  for (const [label, service, routing] of [
    ['a BlackHoleQueueClient', 'BlackHoleQueueClient', { connection: 'authn-mail' }],
    ['a missing connection', null, { connection: 'authn-mail' }],
    ['a list with one connection that drops', 'BlackHoleQueueClient', [{ connection: 'app-queue' }, { connection: 'authn-mail' }]],
  ] as const) {
    it(`QueueAuthnMailDispatcher with AuthnMailJob routed to ${label} stops the password service in production, not in test`, async () => {
      const values = config('QueueAuthnMailDispatcher', service, routing);
      const app = await boot(values, 'production');
      const err = await errorOf(app.resolve<PasswordService>(PasswordService));
      expect(err).to.be.instanceOf(InvalidOption);
      expect((err as Error).message).to.contain(ROUTE);

      expect(await chosen(values, 'test')).to.be.instanceOf(QueueAuthnMailDispatcher);
    });
  }

  it('without a route, or with one that names no connection, AuthnMailJob goes to queue.default, which the check follows', async () => {
    for (const routing of [null, 'some-channel', { channel: 'mails' }]) {
      const values = config('QueueAuthnMailDispatcher', null, routing);
      expect(await chosen(values, 'production')).to.be.instanceOf(QueueAuthnMailDispatcher);
      values.queue.connections[0].service = 'BlackHoleQueueClient';
      const err = await errorOf(chosen(values, 'production'));
      expect(err).to.be.instanceOf(InvalidOption);
      expect((err as Error).message).to.contain('"app-queue"');
    }
  });

  it('a route to a connection that delivers, or the inline delivery, boots in production', async () => {
    expect(await chosen(config('QueueAuthnMailDispatcher'), 'production')).to.be.instanceOf(QueueAuthnMailDispatcher);
    expect(await chosen(config('InlineAuthnMailDispatcher', 'BlackHoleQueueClient'), 'production')).to.be.instanceOf(InlineAuthnMailDispatcher);
  });
});
