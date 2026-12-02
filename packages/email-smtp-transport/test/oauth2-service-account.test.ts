import 'mocha';
import { expect } from 'chai';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const CHILD = fileURLToPath(new URL('./fixtures/service-account-child.ts', import.meta.url));

const REFUSAL = 'Email smtp connection orders-mail has an OAuth2 service account (serviceClient) without privateKey or user: set both, or remove serviceClient';
const WITHOUT_USER = 'Email smtp connection orders-mail has an OAuth2 auth without user: nodemailer would connect without logging in; set user';

interface ChildRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** One resolve() in a fresh process: nodemailer's unhandled 'error' event ends the process it happens in. */
function runChild(options: object): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--experimental-specifier-resolution=node', '--loader=ts-node/esm', CHILD, JSON.stringify(options)], {
      cwd: PACKAGE,
      env: { ...process.env, NODE_OPTIONS: '', TS_NODE_PROJECT: 'tsconfig.json' },
      stdio: ['ignore', 'pipe', 'pipe'],
      // a margin for a loaded machine: thirteen children start ts-node at once
      timeout: 150_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

const USER = 'svc-orders@example.invalid';
const SERVICE_ACCOUNT = { type: 'OAuth2', serviceClient: '1234567890', accessUrl: '$TOKEN_URL' };

const refused: Array<[form: string, options: object]> = [
  ['S1 serviceClient and user without privateKey', { auth: { ...SERVICE_ACCOUNT, user: USER } }],
  ['S2 serviceClient, privateKey and service without user', { auth: { ...SERVICE_ACCOUNT, privateKey: '$KEY', service: 'gmail' } }],
  ['S3 S1 with a pool', { auth: { ...SERVICE_ACCOUNT, user: USER }, pool: true }],
  ['S4 S1 with the type in lower case', { auth: { ...SERVICE_ACCOUNT, type: 'oauth2', user: USER } }],
  ['S6 S1 with an empty privateKey', { auth: { ...SERVICE_ACCOUNT, user: USER, privateKey: '' } }],
  // a pool builds the OAuth2 login even without user or service, so S8 pooled reaches the same crash
  ['S10 serviceClient and privateKey without user or service, pooled', { auth: { ...SERVICE_ACCOUNT, privateKey: '$KEY' }, pool: true }],
];

const controls: Record<string, object> = {
  S5: { auth: { ...SERVICE_ACCOUNT, serviceClient: '', user: USER } },
  S7: { auth: { type: 'OAuth2', user: USER, privateKey: '$KEY', accessUrl: '$TOKEN_URL' } },
  S8: { auth: { ...SERVICE_ACCOUNT, privateKey: '$KEY' } },
  S9: { auth: { ...SERVICE_ACCOUNT, user: USER }, url: '$SMTP_URL' },
  C1: { auth: { ...SERVICE_ACCOUNT, user: USER, privateKey: '$KEY' } },
  C2: { auth: { type: 'OAuth2', user: USER, clientId: 'orders-client', clientSecret: 'cs-orders-7d1f', refreshToken: 'rt-orders-4b8e', accessUrl: '$TOKEN_URL' } },
  C3: { auth: { type: 'OAuth2', user: USER, accessToken: 'at-orders-9c2a' } },
};

describe('smtp transport - an incomplete OAuth2 service account is refused at resolve() instead of ending the process', function () {
  this.timeout(300_000);
  const runs = new Map<string, ChildRun>();

  before(async () => {
    const all = [...refused.map(([form, options]): [string, object] => [form, options]), ...Object.entries(controls)];
    await Promise.all(all.map(async ([name, options]) => runs.set(name, await runChild(options))));
  });

  const reportOf = (name: string): unknown => {
    const run = runs.get(name);
    expect(run?.signal, `${name} ended by itself`).to.eq(null);
    expect(run?.code, run?.stderr).to.eq(0);
    expect(run?.stderr).to.not.include("Unhandled 'error' event");
    return JSON.parse(run?.stdout ?? '');
  };

  for (const [form] of refused) {
    it(`refuses ${form} with InvalidArgument before createTransport`, () => {
      const report = reportOf(form);

      expect(report).to.deep.include({ thrown: 'InvalidArgument', message: REFUSAL, created: false, mails: 0, auth: [], asked: [], dialled: 0 });
      expect(report).to.have.deep.property('address', ['127.0.0.1', '127.0.0.1']);
    });
  }

  it('keeps S5 (an empty serviceClient) failing as before, at verify', () => {
    expect(reportOf('S5')).to.deep.include({ thrown: 'UnexpectedServerError', cause: "Can't create new access token for user", created: true });
  });

  it('keeps S7 (privateKey without serviceClient) failing as before, at verify', () => {
    expect(reportOf('S7')).to.deep.include({ thrown: 'UnexpectedServerError', cause: "Can't create new access token for user", created: true });
  });

  it('refuses S8 (a service account without user or service, no pool), which nodemailer would use without logging in', () => {
    expect(reportOf('S8')).to.deep.include({ thrown: 'InvalidArgument', message: WITHOUT_USER, created: false, mails: 0, auth: [], dialled: 0 });
  });

  it('keeps S9 (an OAuth2 auth beside options.url, which replaces it) sending', () => {
    expect(reportOf('S9')).to.deep.include({ thrown: 'undefined', sent: true, mails: 1 });
  });

  it('keeps a refresh-token login (no service account) logging in with XOAUTH2 and sending', () => {
    expect(reportOf('C2')).to.deep.include({ thrown: 'undefined', sent: true, mails: 1 });
  });

  it('keeps an access-token login (no service account) logging in with XOAUTH2 and sending', () => {
    expect(reportOf('C3')).to.deep.include({ thrown: 'undefined', sent: true, mails: 1 });
  });

  it('keeps a complete service account logging in with XOAUTH2 and sending', () => {
    expect(reportOf('C1')).to.deep.include({ thrown: 'undefined', sent: true, mails: 1, auth: ['AUTH XOAUTH2', 'AUTH XOAUTH2'] });
  });
});
