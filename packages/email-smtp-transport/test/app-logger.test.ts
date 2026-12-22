import 'mocha';
import { expect } from 'chai';
import { randomBytes } from 'crypto';
import { createServer } from 'http';
import { format } from 'util';
import _ from 'lodash';
import * as nodemailer from 'nodemailer';

import { EmailConnectionOptions } from '@spinajs/email';

import { EmailSenderSmtp } from '../src/index.js';
import { EchoingSmtpServer, credentialForms } from './echoing-smtp-server.js';
import { DnsTripwire, SocketGuard } from './network-guards.js';
import { configure } from './proxy-attempt.js';
import { smtpOptions } from './smtp-options.js';

const random = (prefix: string, bytes: number): string => `${prefix}${randomBytes(bytes).toString('hex')}`;
const USER = 'orders@example.invalid';
const PASSWORD = random('pw', 8);
const ACCESS_TOKEN = random('at', 10);
const REFRESH_TOKEN = random('rt', 10);
const CLIENT_SECRET = random('cs', 10);

const xoauth2 = (token: string): string => Buffer.from(`user=${USER}\u0001auth=Bearer ${token}\u0001\u0001`).toString('base64');

interface Call {
  level: string;
  entry: string;
  text: string;
}

/** An application logger whose methods need `this`: called unbound, the private field throws. */
class RecordingLogger {
  #calls: Call[] = [];

  public get Calls(): Call[] {
    return this.#calls;
  }

  /** nodemailer's Logger type is bunyan's, which has a level setter; nodemailer never calls it. */
  public level(_level: string): void {
    this.#calls = [...this.#calls];
  }

  public trace(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('trace', entry, message, args);
  }

  public debug(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('debug', entry, message, args);
  }

  public info(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('info', entry, message, args);
  }

  public warn(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('warn', entry, message, args);
  }

  public error(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('error', entry, message, args);
  }

  public fatal(entry: unknown, message: unknown, ...args: unknown[]): void {
    this.#record('fatal', entry, message, args);
  }

  #record(level: string, entry: unknown, message: unknown, args: unknown[]): void {
    const errors = (_key: string, value: unknown): unknown => (value instanceof Error ? { name: value.name, message: value.message, response: Reflect.get(value, 'response'), stack: value.stack } : value);
    this.#calls.push({ level, entry: JSON.stringify(entry, errors), text: format(String(message), ...args) });
  }
}

class LoggedSender extends EmailSenderSmtp {
  /** The logger option nodemailer was given. */
  public get NodemailerLogger(): unknown {
    return _.get(this.Transporter?.options, 'logger');
  }

  public close(): void {
    this.Transporter?.close();
  }
}

const printed = (logger: RecordingLogger): string => logger.Calls.map((call) => `${call.level} ${call.entry} ${call.text}`).join('\n');
const formsIn = (text: string, forms: readonly string[]): string[] => forms.filter((form) => text.includes(form) || text.includes(form.replace(/=+$/, '')));

/** nodemailer logs "Connection closed" when the socket's close event arrives, after verify settled. */
async function closed(logger: RecordingLogger): Promise<void> {
  while (!logger.Calls.some((call) => call.text === 'Connection closed')) await new Promise((resolve) => setTimeout(resolve, 10));
}

describe('smtp transport - an application logger passed to nodemailer receives its lines with the credentials redacted', function () {
  this.timeout(30000);
  const tripwire = new DnsTripwire();
  const guard = new SocketGuard();
  const server = new EchoingSmtpServer();
  let tokenReply: object = {};
  const endpoint = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(tokenReply));
    });
  });
  let accessUrl = '';
  let endpointAddress = '';

  async function run(connection: Partial<EmailConnectionOptions>, send = false): Promise<{ sender: LoggedSender; resolved: unknown; sent: unknown }> {
    const sender = new LoggedSender(smtpOptions({ host: '127.0.0.1', port: server.Port, resilience: { retries: 0, timeout: 5000 }, ...connection }));
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, () => undefined])) });
    const resolved = await sender.resolve().then(
      () => undefined,
      (error: unknown) => error,
    );
    const sent = send
      ? await sender.send({ to: ['rcpt@example.invalid'], from: USER, subject: 'Your order', connection: 'orders-mail', text: 'hello' }).then(
          () => undefined,
          (error: unknown) => error,
        )
      : undefined;
    sender.close();
    return { sender, resolved, sent };
  }

  before(async () => {
    tripwire.install();
    guard.install();
    await server.listen('127.0.0.1');
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
    const address = endpoint.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    endpointAddress = typeof address === 'object' && address !== null ? address.address : '';
    accessUrl = `http://127.0.0.1:${port}/token`;
    guard.AllowedPorts.add(server.Port);
    guard.AllowedPorts.add(port);
    await configure();
  });

  after(async () => {
    await server.close();
    await new Promise((resolve) => endpoint.close(resolve));
    guard.restore();
    tripwire.restore();
  });

  beforeEach(() => {
    server.Sessions = [];
    server.Echo = true;
    server.Accepted = 0;
    tokenReply = { access_token: random('ft', 10), expires_in: 3600 };
    tripwire.Asked = [];
  });

  it('runs its fakes on loopback only', () => {
    expect([server.Address, endpointAddress]).to.deep.eq(['127.0.0.1', '127.0.0.1']);
  });

  it('redacts an echoed AUTH PLAIN line in the debug transcript', async () => {
    const logger = new RecordingLogger();
    await run({ user: USER, password: PASSWORD, options: { logger, debug: true } });

    expect(formsIn(printed(logger), credentialForms(USER, PASSWORD))).to.deep.eq([]);
    expect(logger.Calls.map((call) => call.text)).to.include('535 rejected: AUTH PLAIN [redacted]');
  });

  it('redacts an echoed AUTH LOGIN password in the debug transcript', async () => {
    const logger = new RecordingLogger();
    await run({ user: USER, password: PASSWORD, options: { logger, debug: true, authMethod: 'LOGIN' } });

    expect(formsIn(printed(logger), credentialForms(USER, PASSWORD))).to.deep.eq([]);
    expect(logger.Calls.map((call) => call.text)).to.include('535 rejected: [redacted]');
  });

  it('redacts an echoed AUTH XOAUTH2 line of a configured access token', async () => {
    const logger = new RecordingLogger();
    await run({ options: { logger, debug: true, auth: { type: 'OAuth2', user: USER, accessToken: ACCESS_TOKEN } } });

    expect(formsIn(printed(logger), [ACCESS_TOKEN, xoauth2(ACCESS_TOKEN)])).to.deep.eq([]);
    expect(logger.Calls.map((call) => call.text)).to.include('535 rejected: AUTH XOAUTH2 [redacted]');
  });

  it("redacts the secret values in nodemailer's OAuth2 token request and reply, and pins their JSON keys", async () => {
    const logger = new RecordingLogger();
    const fetched = String(Reflect.get(tokenReply, 'access_token'));
    await run({ options: { logger, debug: true, auth: { type: 'OAuth2', user: USER, refreshToken: REFRESH_TOKEN, clientId: 'orders-client', clientSecret: CLIENT_SECRET, accessUrl } } });
    const text = printed(logger);

    expect(text).to.not.include(`"client_secret":"${CLIENT_SECRET.slice(0, 6)}`);
    expect(text).to.not.include(`"refresh_token":"${REFRESH_TOKEN.slice(0, 6)}`);
    expect(text).to.not.include(`"access_token":"${fetched.slice(0, 6)}`);
    expect(text).to.include('"client_secret":"[redacted]"');
    expect(text).to.include('"refresh_token":"[redacted]"');
    expect(text).to.include('"access_token":"[redacted]"');
    expect(formsIn(text, [xoauth2(fetched)])).to.deep.eq([]);
  });

  it('redacts a rotated refresh token and an id token that the token endpoint returns', async () => {
    const rotated = random('rotated', 12);
    const idToken = random('idt', 24);
    tokenReply = { access_token: random('ft', 10), refresh_token: rotated, id_token: idToken, expires_in: 3600 };
    const logger = new RecordingLogger();
    await run({ options: { logger, debug: true, auth: { type: 'OAuth2', user: USER, refreshToken: REFRESH_TOKEN, clientId: 'orders-client', clientSecret: CLIENT_SECRET, accessUrl } } });
    const text = printed(logger);

    expect(text).to.include('Response: ');
    expect(text).to.not.include(rotated);
    expect(text).to.not.include(idToken);
  });

  it('redacts the errors in the pool and send error entries, and the package still throws its own redacted copy', async () => {
    server.Accepted = 1;
    const logger = new RecordingLogger();
    const { resolved, sent } = await run({ user: USER, password: PASSWORD, options: { logger, debug: true, pool: true } }, true);
    const errors = logger.Calls.filter((call) => call.level === 'error');

    expect(resolved).to.eq(undefined);
    expect(errors.map((call) => call.text.split(':')[0])).to.include.members(['Pool Error for #1', 'Send Error']);
    expect(formsIn(printed(logger), credentialForms(USER, PASSWORD))).to.deep.eq([]);
    expect(sent).to.include({ code: 'EAUTH', responseCode: 535 });
    // the package's catch made its own copy: nodemailer's error object reached it unmodified, still holding the form
    expect(sent).to.have.property('stack').that.does.not.include('smtp-connection');
  });

  it('passes a run without secrets through unchanged: the same lines at the same levels as nodemailer alone', async () => {
    server.Echo = false;
    const wrapped = new RecordingLogger();
    await run({ user: USER, password: PASSWORD, options: { logger: wrapped, debug: false } });
    await closed(wrapped);
    const alone = new RecordingLogger();
    const transport = nodemailer.createTransport({ host: '127.0.0.1', port: server.Port, auth: { user: USER, pass: PASSWORD }, logger: alone, debug: false });
    await transport.verify().catch(() => undefined);
    transport.close();
    await closed(alone);

    expect(wrapped.Calls.map((call) => [call.level, call.text])).to.deep.eq(alone.Calls.map((call) => [call.level, call.text]));
    expect(printed(wrapped)).to.not.include('[redacted]');
  });

  it("leaves the application's logger object as it is and calls its methods on it", async () => {
    const logger = new RecordingLogger();
    const before = Object.getOwnPropertyNames(logger);
    const { sender } = await run({ user: USER, password: PASSWORD, options: { logger, debug: true } });

    expect(Object.getOwnPropertyNames(logger)).to.deep.eq(before);
    expect(logger.Calls.length, 'the methods ran with this bound to the logger').to.be.greaterThan(0);
    expect(sender.NodemailerLogger).to.not.eq(logger);
  });

  it('passes logger: true and an absent logger to nodemailer unchanged', async () => {
    const console = await run({ user: USER, password: PASSWORD, options: { logger: true } });
    const none = await run({ user: USER, password: PASSWORD });

    expect(console.sender.NodemailerLogger).to.eq(true);
    expect(none.sender.NodemailerLogger).to.eq(undefined);
  });
});
