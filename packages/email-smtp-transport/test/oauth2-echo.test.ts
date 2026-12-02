import 'mocha';
import { expect } from 'chai';
import { randomBytes } from 'crypto';
import { createServer, Server } from 'http';
import { inspect } from 'util';

import { EmailConnectionOptions } from '@spinajs/email';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { EmailSenderSmtp } from '../src/index.js';
import { EchoingSmtpServer } from './echoing-smtp-server.js';
import { DnsTripwire, SocketGuard } from './network-guards.js';
import { configure } from './proxy-attempt.js';

const random = (prefix: string, bytes: number): string => `${prefix}${randomBytes(bytes).toString('hex')}`;
const USER = `${random('u', 4)}@example.invalid`;
const ACCESS_TOKEN = random('at', 9);
const REFRESH_TOKEN = random('rt', 9);
const CLIENT_SECRET = random('cs', 9);

/** The AUTH XOAUTH2 argument as nodemailer builds it. */
const xoauth2 = (token: string): string => Buffer.from(`user=${USER}\u0001auth=Bearer ${token}\u0001\u0001`).toString('base64');

/** Every OAuth2 secret, raw and as the base64 XOAUTH2 line with and without padding. */
const SECRETS = [ACCESS_TOKEN, REFRESH_TOKEN, CLIENT_SECRET, xoauth2(ACCESS_TOKEN), xoauth2(ACCESS_TOKEN).replace(/=+$/, '')];

class ClosableSender extends EmailSenderSmtp {
  public close(): void {
    this.Transporter?.close();
  }
}

class UnpaddedEchoingSmtpServer extends EchoingSmtpServer {
  protected refusal(line: string): string {
    return `535 rejected: ${line.replace(/=+$/, '')}\r\n`;
  }
}

/** A token endpoint that answers every request with one status and JSON body. */
class FakeTokenEndpoint {
  public Port = 0;

  public Address = '';

  public Requests = 0;

  public Status = 400;

  public Body: object = {};

  private Server: Server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      this.Requests += 1;
      res.writeHead(this.Status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(this.Body));
    });
  });

  public async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.Server.once('error', reject);
      this.Server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.Server.address();
    this.Port = typeof address === 'object' && address !== null ? address.port : 0;
    this.Address = typeof address === 'object' && address !== null ? address.address : '';
  }

  public close(): Promise<void> {
    return new Promise((resolve) => this.Server.close(() => resolve()));
  }
}

interface LogCall {
  level: string;
  args: unknown[];
}

const show = (value: unknown): string => inspect(value, { depth: null, showHidden: true });

const causeOf = (error: unknown): unknown => (error instanceof Error ? error.cause : undefined);

const secretsIn = (text: string, secrets: readonly string[] = SECRETS): string[] => secrets.filter((secret) => text.includes(secret));

describe('smtp transport - an OAuth2 login gets no access token, refresh token or client secret into an error or a log line', function () {
  this.timeout(30000);
  const tripwire = new DnsTripwire();
  const guard = new SocketGuard();
  const server = new EchoingSmtpServer();
  const endpoint = new FakeTokenEndpoint();
  let logs: LogCall[] = [];

  async function connect(auth: object, connection: Partial<EmailConnectionOptions> = {}): Promise<unknown> {
    const sender = new ClosableSender({
      service: 'EmailSenderSmtp',
      name: 'orders-mail',
      host: '127.0.0.1',
      port: server.Port,
      resilience: { retries: 0, delay: 1, timeout: 5000 },
      options: { auth: { type: 'OAuth2', user: USER, ...auth } },
      ...connection,
    });
    const record = (level: string) => (...args: unknown[]) => void logs.push({ level, args });
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, record(level)])) });
    const resolved = await sender.resolve().then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();
    return resolved;
  }

  const printed = (thrown: unknown): string => [show(thrown), ...logs.map((call) => show(call.args))].join('\n');
  const refresh = (): object => ({ refreshToken: REFRESH_TOKEN, clientId: 'orders-client', clientSecret: CLIENT_SECRET, accessUrl: `http://127.0.0.1:${endpoint.Port}/token` });

  before(async () => {
    tripwire.install();
    guard.install();
    await server.listen('127.0.0.1');
    await endpoint.listen();
    guard.AllowedPorts.add(server.Port);
    guard.AllowedPorts.add(endpoint.Port);
    await configure();
  });

  after(async () => {
    await server.close();
    await endpoint.close();
    guard.restore();
    tripwire.restore();
  });

  beforeEach(() => {
    tripwire.Asked = [];
    guard.Dialled = [];
    server.Sessions = [];
    server.Echo = true;
    server.Accepted = 0;
    endpoint.Requests = 0;
    logs = [];
  });

  it('listens the fake SMTP server and token endpoint on loopback only', () => {
    expect(server.Address).to.eq('127.0.0.1');
    expect(endpoint.Address).to.eq('127.0.0.1');
  });

  it('leaves an OAuth2 login that works untouched', async () => {
    server.Accepted = 1;
    const resolved = await connect({ accessToken: ACCESS_TOKEN });

    expect(resolved).to.eq(undefined);
    expect(server.Sessions.flat()).to.include(`AUTH XOAUTH2 ${xoauth2(ACCESS_TOKEN)}`);
    expect(logs.map((call) => call.level)).to.deep.eq(['info', 'success']);
  });

  it('redacts an echoed AUTH XOAUTH2 line in the verify error, its log line and the cause', async () => {
    const resolved = await connect({ accessToken: ACCESS_TOKEN });

    expect(server.Sessions.flat(), 'the server got the token and quoted it').to.include(`AUTH XOAUTH2 ${xoauth2(ACCESS_TOKEN)}`);
    expect(resolved).to.be.instanceOf(UnexpectedServerError);
    expect(secretsIn(printed(resolved))).to.deep.eq([]);
    expect(causeOf(resolved)).to.include({ code: 'EAUTH', command: 'AUTH XOAUTH2', responseCode: 535 });
    expect(logs.find((call) => call.level === 'error')?.args[0]).to.have.property('error', causeOf(resolved));
    expect(tripwire.Asked).to.deep.eq([]);
  });

  it('treats an auth type written in lower case as OAuth2, as nodemailer does', async () => {
    const sender = new ClosableSender({
      service: 'EmailSenderSmtp',
      name: 'orders-mail',
      host: '127.0.0.1',
      port: server.Port,
      resilience: { retries: 0, delay: 1, timeout: 5000 },
      options: { auth: { type: 'oauth2', user: USER, accessToken: ACCESS_TOKEN } },
    });
    const record = (level: string) => (...args: unknown[]) => void logs.push({ level, args });
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, record(level)])) });
    const resolved = await sender.resolve().then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();

    expect(server.Sessions.flat()).to.include(`AUTH XOAUTH2 ${xoauth2(ACCESS_TOKEN)}`);
    expect(secretsIn(printed(resolved))).to.deep.eq([]);
  });

  it('redacts an echoed AUTH XOAUTH2 line quoted without its base64 padding', async () => {
    const unpadded = new UnpaddedEchoingSmtpServer();
    await unpadded.listen('127.0.0.1');
    guard.AllowedPorts.add(unpadded.Port);
    // a token length whose XOAUTH2 line needs padding
    const token = [ACCESS_TOKEN, `${ACCESS_TOKEN}x`, `${ACCESS_TOKEN}xy`].find((candidate) => xoauth2(candidate).endsWith('=')) ?? ACCESS_TOKEN;
    try {
      const resolved = await connect({ accessToken: token }, { port: unpadded.Port });

      expect(xoauth2(token)).to.match(/=$/);
      expect(unpadded.Sessions.flat()).to.include(`AUTH XOAUTH2 ${xoauth2(token)}`);
      expect(secretsIn(printed(resolved), [token, xoauth2(token).replace(/=+$/, '')])).to.deep.eq([]);
    } finally {
      await unpadded.close();
    }
  });

  it('redacts a refresh token and client secret that the token endpoint quotes in its error', async () => {
    endpoint.Status = 400;
    endpoint.Body = { error: 'invalid_grant', error_description: `refresh token ${REFRESH_TOKEN} of a client with secret ${CLIENT_SECRET} was revoked` };
    const resolved = await connect(refresh());

    expect(endpoint.Requests).to.eq(1);
    expect(resolved).to.be.instanceOf(UnexpectedServerError);
    expect(causeOf(resolved)).to.include({ code: 'EAUTH' });
    expect(causeOf(resolved)).to.have.property('message').that.includes('invalid_grant: refresh token [redacted]');
    expect(secretsIn(printed(resolved))).to.deep.eq([]);
  });

  it('passes an error on unchanged for OAuth2 secrets shorter than 4 characters', async () => {
    // a closed port: the message "connect ECONNREFUSED 127.0.0.1:<port>" holds both short secrets
    const closed = new FakeTokenEndpoint();
    await closed.listen();
    await closed.close();
    guard.AllowedPorts.add(closed.Port);
    const resolved = await connect({ refreshToken: 'co', clientId: 'orders-client', clientSecret: 'ne', accessUrl: `http://127.0.0.1:${closed.Port}/token` });

    expect(causeOf(resolved)).to.have.property('message', `connect ECONNREFUSED 127.0.0.1:${closed.Port}`);
    expect(causeOf(resolved)).to.have.property('syscall', 'connect');
  });
});
