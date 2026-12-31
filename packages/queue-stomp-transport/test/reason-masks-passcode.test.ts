import 'mocha';
import { expect } from 'chai';
import { createServer } from 'node:net';
import { inspect } from 'node:util';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const NAME = 'stomp-reason-masks';
const LOGIN = 'made-up-login-user';
const PASS = 'made-up-pass-word';
const CREDENTIALS = `login=${LOGIN} passcode=${PASS}`;

type Call = [level: string, ...args: unknown[]];

class ProbeClient extends StompQueueClient {
  public readonly calls: Call[] = [];

  constructor(options: IQueueConnectionOptions) {
    super(options);
    const at =
      (level: string) =>
      (...args: unknown[]): void => {
        this.calls.push([level, ...args]);
      };
    // @Logger injection does not run for a direct `new`.
    Object.defineProperty(this, 'Log', {
      configurable: true,
      value: { trace: at('trace'), debug: at('debug'), info: at('info'), success: at('success'), warn: at('warn'), error: at('error'), fatal: at('fatal'), security: at('security') },
    });
  }

  /** What stompjs does with every frame it sends. */
  public printFrame(text: string): void {
    this.Client.debug(text);
  }

  public logged(level: string): Call[] {
    return this.calls.filter(([at]) => at === level);
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

function options(port: number, extra: Partial<IQueueConnectionOptions> = {}, transport: Record<string, unknown> = {}): IQueueConnectionOptions {
  return connectionOptions({
    name: NAME,
    host: `ws://127.0.0.1:${port}/stomp`,
    login: LOGIN,
    password: PASS,
    reconnectDelay: 50,
    connectionTimeout: 1000,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
    ...extra,
    options: transport,
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const fullText = (value: unknown): string => inspect(value, { depth: null, showHidden: true });

type Outcome = { state: 'resolved' } | { state: 'rejected'; error: unknown } | { state: 'pending' };

async function settledWithin(promise: Promise<void>, ms: number): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'pending' }), ms);
  });
  try {
    return await Promise.race([promise.then((): Outcome => ({ state: 'resolved' }), (error: unknown): Outcome => ({ state: 'rejected', error })), pending]);
  } finally {
    clearTimeout(timer);
  }
}

const messageOf = (outcome: Outcome): string => (outcome.state === 'rejected' && outcome.error instanceof Error ? outcome.error.message : `not rejected: ${outcome.state}`);

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${address.address}, not 127.0.0.1`);
  return address.port;
}

/** A STOMP broker on 127.0.0.1: answers the n-th CONNECT with `answer(n)`, or with CONNECTED. */
async function broker(answer: (n: number) => string | undefined = () => undefined): Promise<{ port: number; drop: () => void; close: () => Promise<void> }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${address.address}, not 127.0.0.1`);
  let connects = 0;
  server.on('connection', (socket) => {
    socket.on('message', (data: Buffer) => {
      const frame = data.toString();
      if (frame.startsWith('CONNECT')) {
        connects++;
        socket.send(answer(connects) ?? 'CONNECTED\nversion:1.2\n\n\0');
      }
      const receipt = /^receipt:(.*)$/m.exec(frame)?.[1];
      if (frame.startsWith('DISCONNECT') && receipt !== undefined) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
    });
  });
  return {
    port: address.port,
    drop: () => {
      for (const socket of server.clients) socket.terminate();
    },
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('stomp transport - reasons mask the configured credentials', function () {
  this.timeout(15000);

  let unhandled: unknown[] = [];
  let savedListeners: NodeJS.UnhandledRejectionListener[] = [];
  const record = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);

    unhandled = [];
    savedListeners = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', record);
  });

  afterEach(() => {
    process.removeListener('unhandledRejection', record);
    for (const listener of savedListeners) process.on('unhandledRejection', listener);
  });

  /** Which configured credentials can be read anywhere: the outcome, every log call, every unhandled rejection. */
  function leaked(outcome: Outcome, client: ProbeClient, values: string[] = [LOGIN, PASS]): string[] {
    const everything = [outcome.state === 'rejected' ? fullText(outcome.error) : '', fullText(client.calls), fullText(unhandled)].join('\n');
    return values.filter((value) => everything.includes(value));
  }

  it('a beforeConnect error quoting the passcode and login: neither is in the rejection', async () => {
    const client = new ProbeClient(
      options(await closedPort(), {}, {
        beforeConnect: () => {
          throw new Error(`token refresh refused ${CREDENTIALS}`);
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect({ state: outcome.state, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', leaked: [] });
    expect(messageOf(outcome)).to.equal(`Queue connection ${NAME}: options.beforeConnect failed: Error: token refresh refused login=*** passcode=***`);
  });

  it('a factory that throws the credentials: neither is in the rejection', async () => {
    const client = new ProbeClient(
      options(await closedPort(), {}, {
        webSocketFactory: () => {
          throw new Error(`socket pool refused ${CREDENTIALS}`);
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect({ state: outcome.state, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', leaked: [] });
    expect(messageOf(outcome)).to.contain('socket pool refused login=*** passcode=***');
  });

  const unprintable: Array<[what: string, value: () => unknown]> = [
    [
      'Object.create(null)',
      () => {
        const bare: unknown = Object.create(null);
        return bare;
      },
    ],
    [
      'an object whose toString throws the credentials',
      () => ({
        toString: () => {
          throw new Error(`toString refused ${CREDENTIALS}`);
        },
      }),
    ],
  ];

  for (const [what, value] of unprintable) {
    it(`a factory that throws ${what} rejects with a fixed reason and nothing of the value`, async () => {
      const client = new ProbeClient(
        options(await closedPort(), {}, {
          webSocketFactory: () => {
            const thrown: unknown = value();
            throw thrown;
          },
        }),
      );
      const outcome = await settledWithin(client.resolve(), 2000);
      await pause(100);
      await settledWithin(client.dispose(), 1000);

      expect({ state: outcome.state, unhandled: unhandled.length, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', unhandled: 0, leaked: [] });
      expect(messageOf(outcome)).to.contain(': [object Object]');
    });
  }

  it('the passcode header of a printed CONNECT frame is masked, also one whose value carries a CR', async () => {
    const client = new ProbeClient(options(await closedPort()));
    await settledWithin(client.resolve(), 2000);

    client.printFrame('>>> CONNECT\npasscode:of-a-provider\rrest\nhost:broker\n\n');
    await settledWithin(client.dispose(), 1000);

    const lines = fullText(client.logged('trace'));
    expect(lines).to.contain('passcode:***');
    expect(lines).to.contain('host:broker');
    expect(lines).to.not.match(/of-a-provider|rest/);
  });

  it('a websocket error and a close reason quoting the credentials: neither is in the rejection or the log', async () => {
    const socket: Stomp.IStompSocket = { binaryType: 'arraybuffer', readyState: Stomp.StompSocketState.CONNECTING, onclose: null, onerror: null, onmessage: null, onopen: null, close: () => undefined, send: () => undefined };
    const client = new ProbeClient(
      options(await closedPort(), {}, {
        webSocketFactory: () => {
          setImmediate(() => {
            // what `ws` hands over: an ErrorEvent-like object with the real error in `error`
            socket.onerror?.({ type: 'error', error: new Error(`tls refused ${CREDENTIALS}`) });
            socket.onclose?.({ code: 4000, reason: `closed ${CREDENTIALS}` });
          });
          return socket;
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await pause(100);
    await settledWithin(client.dispose(), 1000);

    expect({ state: outcome.state, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', leaked: [] });
    expect(messageOf(outcome)).to.contain('websocket error: tls refused login=*** passcode=***');
    expect(fullText(client.logged('warn'))).to.contain('closed login=*** passcode=***');
  });

  it("the broker's ERROR frame echoing the credentials: neither is in the rejection, the error logs or the frame lines", async () => {
    const stomp = await broker(() => `ERROR\nmessage:login ${LOGIN} refused with passcode ${PASS}\n\necho ${CREDENTIALS}\0`);
    const client = new ProbeClient(options(stomp.port));
    try {
      const outcome = await settledWithin(client.resolve(), 3000);
      await pause(100);

      expect({ state: outcome.state, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', leaked: [] });
      expect(messageOf(outcome)).to.contain('login *** refused with passcode ***');
      expect(fullText(client.logged('error'))).to.contain('echo login=*** passcode=***');
    } finally {
      await settledWithin(client.dispose(), 1000);
      await stomp.close();
    }
  });

  it('a passcode from the credential provider is masked, and so is the configured password it replaced', async () => {
    DI.register(
      class {
        public getCredentials(): Promise<{ login: string; passcode: string }> {
          return Promise.resolve({ login: LOGIN, passcode: 'rotated-made-up-passcode' });
        }
      },
    ).as('ReasonMasksRotatingProvider');
    // the CONNECT frame no longer carries the configured password, so only `options.password` can mask it here
    const stomp = await broker(() => `ERROR\nmessage:passcode rotated-made-up-passcode refused, was ${PASS}\n\n\0`);
    const client = new ProbeClient(options(stomp.port, { credentialProvider: 'ReasonMasksRotatingProvider' }));
    try {
      const outcome = await settledWithin(client.resolve(), 3000);

      expect({ state: outcome.state, leaked: leaked(outcome, client, ['rotated-made-up-passcode', PASS]) }).to.deep.equal({ state: 'rejected', leaked: [] });
      expect(messageOf(outcome)).to.contain('passcode *** refused, was ***');
    } finally {
      await settledWithin(client.dispose(), 1000);
      await stomp.close();
    }
  });

  it('a login from the credential provider is masked in the rejection, the error logs and the frame lines', async () => {
    DI.register(
      class {
        public getCredentials(): Promise<{ login: string; passcode: string }> {
          return Promise.resolve({ login: 'rotated-made-up-login', passcode: 'rotated-made-up-pass' });
        }
      },
    ).as('ReasonMasksHeaderLoginProvider');
    const stomp = await broker(() => 'ERROR\nmessage:login rotated-made-up-login refused\n\n\0');
    const client = new ProbeClient(options(stomp.port, { credentialProvider: 'ReasonMasksHeaderLoginProvider' }));
    try {
      const outcome = await settledWithin(client.resolve(), 3000);
      await pause(100);

      expect({ state: outcome.state, leaked: leaked(outcome, client, ['rotated-made-up-login']) }).to.deep.equal({ state: 'rejected', leaked: [] });
      expect(messageOf(outcome)).to.contain('login *** refused');
    } finally {
      await settledWithin(client.dispose(), 1000);
      await stomp.close();
    }
  });

  it('a login that is part of the password does not leave the rest of the password readable', async () => {
    const login = 'made-up-admin';
    const password = `${login}-k3y-rest`;
    const client = new ProbeClient(
      options(await closedPort(), { login, password }, {
        beforeConnect: () => {
          throw new Error(`refused password=${password}`);
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect({ state: outcome.state, leaked: leaked(outcome, client, [password, '-k3y-rest']) }).to.deep.equal({ state: 'rejected', leaked: [] });
    expect(messageOf(outcome)).to.contain('refused password=***');
  });

  it('a credential provider error quoting the credentials: neither is in the rejection, and its cause is redacted', async () => {
    DI.register(
      class {
        public getCredentials(): Promise<never> {
          return Promise.reject(new Error(`token fetch failed for ${LOGIN}:${PASS}`));
        }
      },
    ).as('ReasonMasksFailingProvider');
    const client = new ProbeClient(options(await closedPort(), { credentialProvider: 'ReasonMasksFailingProvider' }));
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect({ state: outcome.state, leaked: leaked(outcome, client) }).to.deep.equal({ state: 'rejected', leaked: [] });
    expect(fullText(outcome.state === 'rejected' ? outcome.error : undefined)).to.contain('token fetch failed for ***:***');
  });

  it('a credential provider error on a reconnect quoting the credentials: no log call holds them, and the raw error is not logged', async () => {
    let calls = 0;
    DI.register(
      class {
        public getCredentials(): Promise<{ login: string; passcode: string }> {
          calls++;
          return calls === 1 ? Promise.resolve({ login: LOGIN, passcode: PASS }) : Promise.reject(new Error(`token fetch failed for ${LOGIN}:${PASS}`));
        }
      },
    ).as('ReasonMasksFlakyProvider');
    const stomp = await broker();
    const client = new ProbeClient(options(stomp.port, { credentialProvider: 'ReasonMasksFlakyProvider' }));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      stomp.drop();
      for (let waited = 0; waited < 3000 && calls < 2; waited += 25) await pause(25);
      await pause(200);

      const failures = client.logged('error').filter(([, , template]) => typeof template === 'string' && template.startsWith('Credential provider'));
      expect(failures).to.have.length(1);
      expect({ raw: failures.some(([, vars]) => typeof vars === 'object' && vars !== null && 'error' in vars), leaked: leaked({ state: 'pending' }, client) }).to.deep.equal({ raw: false, leaked: [] });
      expect(fullText(failures)).to.contain('token fetch failed for ***:***');
    } finally {
      await settledWithin(client.dispose(), 1000);
      await stomp.close();
    }
  });

  it('control: credentials shorter than 4 characters are not masked (the length floor)', async () => {
    const client = new ProbeClient(
      options(await closedPort(), { login: 'xyz', password: 'abc' }, {
        beforeConnect: () => {
          throw new Error('refused login xyz passcode abc');
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect(messageOf(outcome)).to.equal(`Queue connection ${NAME}: options.beforeConnect failed: Error: refused login xyz passcode abc`);
  });

  it('control: a reason without credentials is unchanged', async () => {
    const client = new ProbeClient(
      options(await closedPort(), {}, {
        beforeConnect: () => {
          throw new Error('the token service is down');
        },
      }),
    );
    const outcome = await settledWithin(client.resolve(), 2000);
    await settledWithin(client.dispose(), 1000);

    expect(messageOf(outcome)).to.equal(`Queue connection ${NAME}: options.beforeConnect failed: Error: the token service is down`);
  });
});
