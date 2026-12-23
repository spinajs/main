import 'mocha';
import { expect } from 'chai';
import { generateKeyPairSync, randomBytes } from 'crypto';
import { createServer } from 'http';

import { InvalidArgument } from '@spinajs/exceptions';

import { EmailSenderSmtp } from '../src/index.js';
import { EchoingSmtpServer } from './echoing-smtp-server.js';
import { DnsTripwire, SocketGuard } from './network-guards.js';
import { configure } from './proxy-attempt.js';
import { smtpOptions } from './smtp-options.js';

const random = (prefix: string, bytes: number): string => `${prefix}${randomBytes(bytes).toString('hex')}`;
const USER = 'orders@example.invalid';

const WITHOUT_USER = 'Email smtp connection orders-mail has an OAuth2 auth without user: nodemailer would connect without logging in; set user';

class ProbedSender extends EmailSenderSmtp {
  public get Created(): boolean {
    return this.Transporter !== undefined;
  }

  public close(): void {
    this.Transporter?.close();
  }
}

interface Outcome {
  refused: string;
  created: boolean;
  sent: string;
  auth: string[];
}

describe('smtp transport - an OAuth2 login nodemailer would skip (no user, no service, no pool) is refused at resolve()', function () {
  this.timeout(30000);
  const tripwire = new DnsTripwire();
  const guard = new SocketGuard();
  const relay = new EchoingSmtpServer();
  const login = new EchoingSmtpServer();
  const endpoint = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: random('ft', 12), expires_in: 3600 }));
    });
  });
  let accessUrl = '';
  let endpointAddress = '';
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

  const serviceAccount = (): object => ({ type: 'OAuth2', serviceClient: '1234567890', privateKey, accessUrl });
  const refresh = (): object => ({ type: 'OAuth2', clientId: 'orders-client', clientSecret: random('cs', 8), refreshToken: random('rt', 8), accessUrl });
  const access = (): object => ({ type: 'OAuth2', accessToken: random('at', 8) });

  /** Resolves a sender with these raw options against `server`, then sends one mail if it resolved. */
  async function outcome(server: EchoingSmtpServer, options: object): Promise<Outcome> {
    const sender = new ProbedSender(smtpOptions({ host: '127.0.0.1', port: server.Port, resilience: { retries: 0, timeout: 5000 }, options }));
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, () => undefined])) });
    const resolved = await sender.resolve().then(
      () => undefined,
      (error: unknown) => error,
    );
    const sent =
      resolved === undefined
        ? await sender.send({ to: ['rcpt@example.invalid'], from: USER, subject: 'Your order', connection: 'orders-mail', text: 'hello' }).then(
            () => 'delivered',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          )
        : 'not tried';
    sender.close();
    return {
      refused: resolved instanceof InvalidArgument ? resolved.message : String(resolved),
      created: sender.Created,
      sent,
      auth: server.Sessions.flat().filter((line) => line.startsWith('AUTH')).map((line) => line.split(' ').slice(0, 2).join(' ')),
    };
  }

  before(async () => {
    tripwire.install();
    guard.install();
    await relay.listen('127.0.0.1');
    await login.listen('127.0.0.1');
    login.RequireLogin = true;
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
    const address = endpoint.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    endpointAddress = typeof address === 'object' && address !== null ? address.address : '';
    accessUrl = `http://127.0.0.1:${port}/token`;
    for (const allowed of [relay.Port, login.Port, port]) guard.AllowedPorts.add(allowed);
    await configure();
  });

  after(async () => {
    await relay.close();
    await login.close();
    await new Promise((resolve) => endpoint.close(resolve));
    guard.restore();
    tripwire.restore();
  });

  beforeEach(() => {
    for (const server of [relay, login]) {
      server.Sessions = [];
      server.Accepted = 1000;
    }
    tripwire.Asked = [];
  });

  it('runs its fakes on loopback only', () => {
    expect([relay.Address, login.Address, endpointAddress]).to.deep.eq(['127.0.0.1', '127.0.0.1', '127.0.0.1']);
  });

  const refused: Array<[form: string, options: () => object]> = [
    ['U1 a service account', () => ({ auth: serviceAccount() })],
    ['U2 a refresh token', () => ({ auth: refresh() })],
    ['U3 an access token', () => ({ auth: access() })],
    ['U5 an access token with the type in lower case', () => ({ auth: { ...access(), type: 'oauth2' } })],
  ];

  for (const [form, options] of refused) {
    for (const [kind, server] of [
      ['an open relay', relay],
      ['a server that requires a login', login],
    ] as const) {
      it(`refuses ${form} without user or service, before createTransport, against ${kind}`, async () => {
        expect(await outcome(server, options())).to.deep.eq({ refused: WITHOUT_USER, created: false, sent: 'not tried', auth: [] });
        expect(server.Sessions).to.deep.eq([]);
        expect(tripwire.Asked).to.deep.eq([]);
      });
    }
  }

  const loggingIn: Array<[form: string, options: () => object]> = [
    ['U4 a pooled refresh token without user', () => ({ auth: refresh(), pool: true })],
    ['U9 a pooled access token without user', () => ({ auth: access(), pool: true })],
    ['U7 an access token with service and no user', () => ({ auth: { ...access(), service: 'gmail' } })],
    ['W1 a service account with user', () => ({ auth: { ...serviceAccount(), user: USER } })],
    ['W2 a refresh token with user', () => ({ auth: { ...refresh(), user: USER } })],
    ['W3 an access token with user', () => ({ auth: { ...access(), user: USER } })],
  ];

  for (const [form, options] of loggingIn) {
    it(`leaves ${form} logging in with XOAUTH2 and sending`, async () => {
      const result = await outcome(login, options());

      expect(result).to.deep.include({ refused: 'undefined', created: true, sent: 'delivered' });
      expect(result.auth).to.include('AUTH XOAUTH2');
    });
  }

  it('leaves U6, an OAuth2 auth without user beside options.url, which replaces it', async () => {
    const result = await outcome(relay, { auth: refresh(), url: `smtp://127.0.0.1:${relay.Port}` });

    expect(result).to.deep.eq({ refused: 'undefined', created: true, sent: 'delivered', auth: [] });
  });
});
