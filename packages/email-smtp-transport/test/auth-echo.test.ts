import 'mocha';
import { expect } from 'chai';
import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import { fileURLToPath } from 'url';
import { inspect } from 'util';

import { EmailConnectionOptions, IEmail } from '@spinajs/email';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { EmailSenderSmtp } from '../src/index.js';
import { EchoingSmtpServer, credentialForms } from './echoing-smtp-server.js';
import { DnsTripwire, SocketGuard } from './network-guards.js';
import { configure } from './proxy-attempt.js';
import { smtpOptions } from './smtp-options.js';

const random = (prefix: string, bytes: number): string => `${prefix}${randomBytes(bytes).toString('hex')}`;
const USER = random('u', 6);
const PASSWORD = random('p', 8);
const FORMS = credentialForms(USER, PASSWORD);

class ClosableSender extends EmailSenderSmtp {
  public close(): void {
    this.Transporter?.close();
  }
}

interface LogCall {
  level: string;
  args: unknown[];
}

const show = (value: unknown): string => inspect(value, { depth: null, showHidden: true });

const causeOf = (error: unknown): unknown => (error instanceof Error ? error.cause : undefined);

class UnpaddedEchoingSmtpServer extends EchoingSmtpServer {
  protected refusal(line: string): string {
    return `535 rejected: ${line.replace(/=+$/, '')}\r\n`;
  }
}

/** The credential forms that occur in a text, raw or percent-encoded. */
const formsIn = (text: string, forms: readonly string[] = FORMS): string[] => forms.filter((form) => text.includes(form) || text.includes(encodeURIComponent(form)));

const mail = (redact?: string[]): IEmail => ({
  to: ['alice@example.invalid'],
  from: 'no-reply@example.invalid',
  subject: 'Your invoice',
  connection: 'orders-mail',
  text: 'hello',
  ...(redact ? { redact } : {}),
});

describe('smtp transport - a server that quotes the AUTH line gets no credential into an error or a log line', function () {
  this.timeout(30000);
  const tripwire = new DnsTripwire();
  const guard = new SocketGuard();
  const server = new EchoingSmtpServer();
  let logs: LogCall[] = [];

  async function connect(connection: Partial<EmailConnectionOptions> = {}): Promise<{ sender: ClosableSender; resolved: unknown }> {
    const sender = new ClosableSender(smtpOptions({
      host: '127.0.0.1',
      port: server.Port,
      user: USER,
      password: PASSWORD,
      resilience: { retries: 0, delay: 1, timeout: 5000 },
      ...connection,
    }));
    const record = (level: string) => (...args: unknown[]) => void logs.push({ level, args });
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, record(level)])) });
    const resolved = await sender.resolve().then(
      () => undefined,
      (error: unknown) => error,
    );
    return { sender, resolved };
  }

  const printed = (thrown: unknown): string => [show(thrown), ...logs.map((call) => show(call.args))].join('\n');

  before(async () => {
    tripwire.install();
    guard.install();
    await server.listen('127.0.0.1');
    guard.AllowedPorts.add(server.Port);
    await configure();
  });

  after(async () => {
    await server.close();
    guard.restore();
    tripwire.restore();
  });

  beforeEach(() => {
    tripwire.Asked = [];
    guard.Dialled = [];
    server.Sessions = [];
    server.Echo = true;
    server.Code = 535;
    server.Accepted = 0;
    logs = [];
  });

  it('listens the fake SMTP server on loopback only', () => {
    expect(server.Address).to.eq('127.0.0.1');
  });

  for (const [method, sent] of [
    ['PLAIN', `AUTH PLAIN ${Buffer.from(`\u0000${USER}\u0000${PASSWORD}`).toString('base64')}`],
    ['LOGIN', Buffer.from(PASSWORD).toString('base64')],
  ]) {
    it(`redacts the echoed AUTH ${method} line in the verify error, its log line and the cause`, async () => {
      const { sender, resolved } = await connect(method === 'LOGIN' ? { options: { authMethod: 'LOGIN' } } : {});
      sender.close();

      expect(server.Sessions.flat(), 'the server got the credential and quoted it').to.include(sent);
      expect(resolved).to.be.instanceOf(UnexpectedServerError);
      expect(formsIn(printed(resolved))).to.deep.eq([]);
      const cause = causeOf(resolved);
      expect(cause).to.include({ name: 'Error', code: 'EAUTH', command: `AUTH ${method}`, responseCode: 535 });
      expect(cause).to.have.property('response').that.includes('535 rejected: ').and.includes('[redacted]');
      expect(cause).to.have.property('message').that.includes('Invalid login: 535 rejected: ');
      const logged = logs.find((call) => call.level === 'error');
      expect(logged?.args[0]).to.have.property('error', cause);
      expect(tripwire.Asked).to.deep.eq([]);
    });
  }

  it('redacts the forms of a password that options.url carries percent-encoded', async () => {
    const password = `${PASSWORD}/x`;
    const { sender, resolved } = await connect({ user: undefined, password: undefined, options: { url: `smtp://${USER}:${encodeURIComponent(password)}@127.0.0.1:${server.Port}` } });
    sender.close();

    expect(server.Sessions.flat()).to.include(`AUTH PLAIN ${Buffer.from(`\u0000${USER}\u0000${password}`).toString('base64')}`);
    expect(formsIn(printed(resolved), credentialForms(USER, password))).to.deep.eq([]);
  });

  it('redacts the echoed AUTH line in a send error and keeps responseCode 535, not retried', async () => {
    server.Accepted = 1;
    const { sender, resolved } = await connect({ resilience: { retries: 2, delay: 1, timeout: 5000 } });
    const thrown = await sender.send(mail()).then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();

    expect(resolved).to.eq(undefined);
    expect(server.Sessions).to.have.length(2);
    expect(thrown).to.include({ name: 'Error', code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535 });
    expect(formsIn(printed(thrown))).to.deep.eq([]);
    expect(logs.filter((call) => call.level === 'error')).to.have.length(1);
  });

  it('still retries a 4xx send error, and redacts it', async () => {
    server.Accepted = 1;
    server.Code = 454;
    const { sender } = await connect({ resilience: { retries: 1, delay: 1, timeout: 5000 } });
    const thrown = await sender.send(mail()).then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();

    expect(server.Sessions, 'verify, then the send and its retry').to.have.length(3);
    expect(thrown).to.include({ responseCode: 454 });
    expect(formsIn(printed(thrown))).to.deep.eq([]);
  });

  it('redacts a send error together with the secret values of the mail', async () => {
    server.Accepted = 1;
    const { sender } = await connect();
    // a secret value of the mail that the server's reply happens to hold
    const thrown = await sender.send(mail(['rejected'])).then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();

    expect(thrown).to.have.property('message').that.includes('Invalid login: 535 [redacted]: ');
    expect(formsIn(printed(thrown))).to.deep.eq([]);
    expect(show(thrown)).to.not.include('rejected');
    expect(show(logs.find((call) => call.level === 'error')?.args[0])).to.not.include('rejected');
  });

  it('redacts the forms of a raw auth object in options', async () => {
    const { sender, resolved } = await connect({ user: undefined, password: undefined, options: { auth: { user: USER, pass: PASSWORD } } });
    sender.close();

    expect(server.Sessions.flat()).to.include(`AUTH PLAIN ${Buffer.from(`\u0000${USER}\u0000${PASSWORD}`).toString('base64')}`);
    expect(resolved).to.be.instanceOf(UnexpectedServerError);
    expect(formsIn(printed(resolved))).to.deep.eq([]);
  });

  it('redacts the forms of the credentials of a url in the query of options.url', async () => {
    const password = `${PASSWORD}/n`;
    const nested = `smtp://${USER}:${encodeURIComponent(password)}@127.0.0.1:${server.Port}`;
    const { sender, resolved } = await connect({ user: undefined, password: undefined, options: { url: `smtp://127.0.0.1:2525/?url=${encodeURIComponent(nested)}` } });
    sender.close();

    expect(server.Sessions.flat()).to.include(`AUTH PLAIN ${Buffer.from(`\u0000${USER}\u0000${password}`).toString('base64')}`);
    expect(formsIn(printed(resolved), credentialForms(USER, password))).to.deep.eq([]);
  });

  it('redacts an echoed AUTH LOGIN password quoted without its base64 padding', async () => {
    const unpadded = new UnpaddedEchoingSmtpServer();
    await unpadded.listen('127.0.0.1');
    guard.AllowedPorts.add(unpadded.Port);
    try {
      const encoded = Buffer.from(PASSWORD).toString('base64');
      const { sender, resolved } = await connect({ port: unpadded.Port, options: { authMethod: 'LOGIN' } });
      sender.close();

      expect(encoded, 'the password needs base64 padding for this test').to.match(/=$/);
      expect(unpadded.Sessions.flat()).to.include(encoded);
      expect(formsIn(printed(resolved), [encoded, encoded.replace(/=+$/, '')])).to.deep.eq([]);
    } finally {
      await unpadded.close();
    }
  });

  it('redacts the base64 forms of a password shorter than 4 characters', async () => {
    const short = 'en';
    const { sender, resolved } = await connect({ password: short });
    sender.close();

    const encoded = credentialForms(USER, short).slice(1);
    expect(server.Sessions.flat()).to.include(`AUTH PLAIN ${encoded[1]}`);
    expect(formsIn(printed(resolved), [...encoded, ...encoded.map((form) => form.replace(/=+$/, ''))])).to.deep.eq([]);
  });

  it('passes an error on unchanged for a password shorter than 4 characters that the reply does not quote', async () => {
    server.Echo = false;
    const { sender, resolved } = await connect({ password: 'e' });
    sender.close();

    const cause = causeOf(resolved);
    expect(cause).to.have.property('message', 'Invalid login: 535 5.7.8 Authentication credentials invalid');
    expect(cause).to.have.property('stack').that.includes('smtp-connection');
  });

  it('passes a verify error that holds no credential on unchanged, as nodemailer made it', async () => {
    server.Echo = false;
    const { sender, resolved } = await connect();
    sender.close();

    const cause = causeOf(resolved);
    expect(cause).to.have.property('message', 'Invalid login: 535 5.7.8 Authentication credentials invalid');
    // nodemailer's own error object carries the stack of the SMTP connection that made it
    expect(cause).to.have.property('stack').that.includes('smtp-connection');
    expect(logs.find((call) => call.level === 'error')?.args[0]).to.have.property('error', cause);
  });

  it('passes a send error that holds no credential on unchanged, as nodemailer made it', async () => {
    server.Echo = false;
    server.Accepted = 1;
    const { sender } = await connect();
    const thrown = await sender.send(mail()).then(
      () => undefined,
      (error: unknown) => error,
    );
    sender.close();

    expect(thrown).to.have.property('stack').that.includes('smtp-connection');
    expect(logs.find((call) => call.level === 'error')?.args[0]).to.have.property('error', thrown);
  });
});

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const CHILD = fileURLToPath(new URL('./fixtures/auth-echo-child.ts', import.meta.url));

describe('smtp transport - an echoed AUTH line prints no credential to stderr', function () {
  this.timeout(120000);

  it('prints no credential form in a fresh process', async () => {
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--experimental-specifier-resolution=node', '--loader=ts-node/esm', CHILD, USER, PASSWORD], {
        cwd: PACKAGE,
        env: { ...process.env, NODE_OPTIONS: '', TS_NODE_PROJECT: 'tsconfig.json' },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 100_000,
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', (exit) => resolve({ code: exit, stdout: out, stderr: err }));
    });

    expect(code, stderr).to.eq(0);
    const report: unknown = JSON.parse(stdout);
    expect(report).to.deep.include({ address: '127.0.0.1', thrown: 'UnexpectedServerError', asked: [] });
    expect(report).to.have.property('quoted', true);
    expect(formsIn(`${stdout}\n${stderr}`)).to.deep.eq([]);
  });
});
