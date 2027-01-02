import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { PasswordService } from '@spinajs/authn/contracts';
import { jobOptions, QueueService } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';
import { disposeTestApps } from '@spinajs/testing';

import { AuthnMailJob, QueueAuthnMailDispatcher } from '../../src/queue/index.js';
import type { AuthnMailRequest } from '../../src/mail/contracts.js';
import type { LocalPasswordService } from '../../src/service.js';
import { LOGIN, PendingAddress, RESET_URL, ctx, setup } from './support.js';

const NEW = 'New-Password-2';

/** The QueueMessage and QueueJob envelope; everything else in a payload is the job's own. */
const ENVELOPE = new Set(['CreatedAt', 'Name', 'Type', 'Persistent', 'Priority', 'RetryCount', 'JobId', 'Initiator', 'ScheduleDelay', 'SchedulePeriod', 'ScheduleRepeat', 'ScheduleCron']);

/** What a broker would hold. */
class CapturingQueue {
  public readonly emitted: IQueueMessage[] = [];
  public async emit(message: IQueueMessage): Promise<string | undefined> {
    this.emitted.push(message);
    return undefined;
  }
}

/** The job as a consumer builds it from the stored payload. */
function consumed(payload: unknown): AuthnMailJob {
  const job = new AuthnMailJob();
  job.hydrate(payload);
  return job;
}

const requestOf = (identity: AuthnMailRequest['identity'], over: Partial<AuthnMailRequest> = {}): AuthnMailRequest => ({ identity, purpose: 'reset', ttlSeconds: 3600, requestedAt: new Date(), ...over });

const serialized = (m: IQueueMessage): Record<string, unknown> => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;

describe('authn mail, queue delivery (MAIL-1, D12, D13, SR-09)', function () {
  this.timeout(60_000);
  afterEach(disposeTestApps);

  /** `emit()` resolves the QueueService of the root container. */
  let queue: CapturingQueue;
  const capturing = () => queue;
  beforeEach(() => {
    queue = new CapturingQueue();
    DI.register(capturing).as(QueueService);
  });
  afterEach(() => {
    DI.unregister(QueueService, capturing);
    DI.uncache(QueueService);
  });

  const queued = () => setup({}, () => new QueueAuthnMailDispatcher());

  /** The stored payload of the job that a dispatch of `request` emits. */
  const payloadOf = async (request: AuthnMailRequest) => {
    await new QueueAuthnMailDispatcher().dispatch(request);
    return serialized(queue.emitted.splice(0)[0]);
  };

  let registered: (() => LocalPasswordService) | undefined;
  /** AuthnMailJob resolves the PasswordService of the container it runs in. */
  const runWith = (service: LocalPasswordService) => {
    registered = () => service;
    DI.register(registered).as(PasswordService);
    DI.uncache(PasswordService);
  };

  afterEach(() => {
    if (registered) {
      // By identity: unregister(factory) alone drops a factory under every other token too.
      DI.unregister(PasswordService, registered);
      registered = undefined;
    }
    DI.uncache(PasswordService);
  });

  it('dispatch emits one AuthnMailJob whose payload holds exactly the D13 fields and no secret, link or address', async () => {
    const x = await queued();
    expect(await x.service.requestReset(LOGIN, ctx())).to.deep.equal({ status: 'accepted' });
    await x.service.drain();

    expect(queue.emitted).to.have.length(1);
    const payload = serialized(queue.emitted[0]);
    expect(payload).to.include({ Name: 'AuthnMailJob', Type: 'JOB', Persistent: true });
    expect(Object.keys(payload).filter((k) => !ENVELOPE.has(k)).sort()).to.deep.equal(['identityId', 'identityType', 'purpose', 'requestedAt', 'ttlSeconds']);
    expect(payload).to.include({ identityType: x.alice.type, identityId: x.alice.id, purpose: 'reset', ttlSeconds: 3600 });
    expect(new Date(payload.requestedAt as string).toISOString()).to.equal(payload.requestedAt);
    expect(x.secrets.rows(), 'no secret exists while the job waits').to.have.length(0);
    expect(x.mailer.mails).to.have.length(0);

    runWith(x.service);
    expect(await consumed(payload).execute()).to.deep.equal({ result: true });
    const [mail] = x.mailer.mails;
    const text = JSON.stringify(payload);
    for (const value of [mail.secret, encodeURIComponent(mail.secret), RESET_URL, LOGIN, encodeURIComponent(LOGIN)]) {
      expect(text).to.not.contain(value);
    }
  });

  it('a lang of the request travels in the payload', async () => {
    expect(await payloadOf(requestOf({ type: 'user', id: 'u-1' }, { purpose: 'invite', ttlSeconds: 900, lang: 'pl' }))).to.include({ lang: 'pl', purpose: 'invite', identityId: 'u-1' });
  });

  it('AuthnMailJob.execute issues the secret and sends at once, queueing nothing', async () => {
    const x = await queued();
    const job = consumed(await payloadOf(requestOf(x.alice)));
    runWith(x.service);

    expect(await job.execute()).to.deep.equal({ result: true });
    // Sent inside execute: a deferred send would leave the mail out here and put a payload on the queue.
    expect(x.mailer.mails).to.have.length(1);
    expect(x.secrets.rows()).to.have.length(1);
    expect(queue.emitted).to.have.length(0);
    expect(await x.service.redeemReset(LOGIN, x.mailer.mails[0].secret, NEW, ctx())).to.deep.equal({ status: 'reset', purpose: 'reset' });
  });

  it('a job of purpose email-change holds no address and delivers to the one pending when it runs', async () => {
    const change = new PendingAddress('first@example.com');
    const x = await setup({ addressChange: change }, () => new QueueAuthnMailDispatcher());
    const payload = await payloadOf(requestOf(x.alice, { purpose: 'email-change' }));
    change.address = 'second@example.com';
    runWith(x.service);

    expect(JSON.stringify(payload)).to.not.contain('@example.com');
    expect(await consumed(payload).execute()).to.deep.equal({ result: true });
    expect(x.mailer.mails.map((m) => [m.purpose, m.to.email])).to.deep.equal([['email-change', 'second@example.com']]);
  });

  it('a retry issues a fresh secret: only the secret of the second run redeems', async () => {
    const x = await queued();
    const payload = await payloadOf(requestOf(x.alice));
    runWith(x.service);

    await consumed(payload).execute();
    await consumed(payload).execute();
    const [first, second] = x.mailer.mails.map((m) => m.secret);
    expect(second).to.not.equal(first);
    expect(await x.service.redeemReset(LOGIN, first, NEW, ctx())).to.deep.equal({ status: 'invalid' });
    expect(await x.service.redeemReset(LOGIN, second, NEW, ctx({ ip: '203.0.113.9' }))).to.deep.equal({ status: 'reset', purpose: 'reset' });
  });

  it('a job past requestedAt + ttlSeconds drops itself with result false and issues nothing', async () => {
    const x = await queued();
    const job = consumed(await payloadOf(requestOf(x.alice, { ttlSeconds: 60, requestedAt: new Date(Date.now() - 61_000) })));
    runWith(x.service);

    expect(await job.execute()).to.deep.equal({ result: false });
    expect(x.mailer.mails).to.have.length(0);
    expect(x.secrets.rows()).to.have.length(0);
  });

  it('runs as system (@Job metadata)', () => {
    expect(jobOptions(new AuthnMailJob())).to.deep.equal({ runAs: 'system' });
  });

  it('dispatch resolves only once the queue has the job, and rejects when it refuses it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    queue.emit = async () => {
      await gate;
      return undefined;
    };
    let handed = false;
    const dispatching = new QueueAuthnMailDispatcher().dispatch(requestOf({ type: 'user', id: 'u-1' })).then(() => (handed = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(handed).to.equal(false);
    release();
    await dispatching;

    queue.emit = () => Promise.reject(new Error('broker down'));
    const refused: unknown = await new QueueAuthnMailDispatcher().dispatch(requestOf({ type: 'user', id: 'u-1' })).catch((err: unknown) => err);
    expect(refused).to.be.instanceOf(Error).with.property('message', 'broker down');
  });
});
