// Run in a fresh node process by oauth2-service-account.test.ts: nodemailer's unhandled 'error' event ends the whole process.
// argv[2]: the connection's raw options as JSON; "$KEY", "$TOKEN_URL" and "$SMTP_URL" are replaced here.
import { DnsTripwire, SocketGuard } from '../network-guards.js';

const tripwire = new DnsTripwire();
const guard = new SocketGuard();
tripwire.install();
guard.install();

const { createServer } = await import('http');
const { generateKeyPairSync } = await import('crypto');
const { EchoingSmtpServer } = await import('../echoing-smtp-server.js');
const { configure } = await import('../proxy-attempt.js');
const { EmailSenderSmtp } = await import('../../src/index.js');
const { smtpOptions } = await import('../smtp-options.js');

class ProbedSender extends EmailSenderSmtp {
  public get Created(): boolean {
    return this.Transporter !== undefined;
  }

  public close(): void {
    this.Transporter?.close();
  }
}

const smtp = new EchoingSmtpServer();
smtp.Accepted = 100;
await smtp.listen('127.0.0.1');
guard.AllowedPorts.add(smtp.Port);

const endpoint = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'fetched-at-2c9e4b', expires_in: 3600 }));
  });
});
await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
const endpointAddress = endpoint.address();
const endpointPort = typeof endpointAddress === 'object' && endpointAddress !== null ? endpointAddress.port : 0;
guard.AllowedPorts.add(endpointPort);

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const raw: unknown = JSON.parse(process.argv[2], (_key, value: unknown) => {
  if (value === '$KEY') return privateKey;
  if (value === '$TOKEN_URL') return `http://127.0.0.1:${endpointPort}/token`;
  if (value === '$SMTP_URL') return `smtp://127.0.0.1:${smtp.Port}`;
  return value;
});

await configure();
const sender = new ProbedSender(smtpOptions({
  host: '127.0.0.1',
  port: smtp.Port,
  resilience: { retries: 0, timeout: 5000 },
  options: typeof raw === 'object' && raw !== null ? raw : {},
}));
Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, () => undefined])) });

const thrown = await sender.resolve().then(
  () => undefined,
  (error: unknown) => error,
);
const sent =
  thrown === undefined
    ? await sender.send({ to: ['rcpt@example.invalid'], from: 'from@example.invalid', subject: 'probe', connection: 'orders-mail', text: 'hello' }).then(
        () => true,
        () => false,
      )
    : false;
sender.close();
await smtp.close();
await new Promise((resolve) => endpoint.close(resolve));

const report = {
  address: [smtp.Address, typeof endpointAddress === 'object' && endpointAddress !== null ? endpointAddress.address : ''],
  thrown: thrown instanceof Error ? thrown.constructor.name : typeof thrown,
  message: thrown instanceof Error ? thrown.message : '',
  cause: thrown instanceof Error && thrown.cause instanceof Error ? thrown.cause.message : '',
  created: sender.Created,
  sent,
  mails: smtp.Mails,
  auth: smtp.Sessions.flat().filter((line) => line.startsWith('AUTH')).map((line) => line.split(' ').slice(0, 2).join(' ')),
  asked: tripwire.Asked,
  dialled: guard.Dialled.length,
};
process.stdout.write(JSON.stringify(report));
