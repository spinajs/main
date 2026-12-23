// Run in a fresh node process by auth-echo.test.ts, so stderr holds only what this one resolve() made Node or a module print.
import { inspect } from 'util';

import { DnsTripwire, SocketGuard } from '../network-guards.js';

const tripwire = new DnsTripwire();
const guard = new SocketGuard();
tripwire.install();
guard.install();

const [user, password] = process.argv.slice(2);
const { EchoingSmtpServer } = await import('../echoing-smtp-server.js');
const { configure } = await import('../proxy-attempt.js');
const { EmailSenderSmtp } = await import('../../src/index.js');
const { smtpOptions } = await import('../smtp-options.js');

const server = new EchoingSmtpServer();
await server.listen('127.0.0.1');
guard.AllowedPorts.add(server.Port);
await configure();

const logs: unknown[] = [];
const sender = new EmailSenderSmtp(smtpOptions({ host: '127.0.0.1', port: server.Port, user, password, resilience: { retries: 0, timeout: 5000 } }));
const record = (...args: unknown[]) => void logs.push(args);
Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'].map((level) => [level, record])) });
const thrown = await sender.resolve().then(
  () => undefined,
  (error: unknown) => error,
);
await server.close();

const plain = `AUTH PLAIN ${Buffer.from(`\u0000${user}\u0000${password}`).toString('base64')}`;
const report = {
  address: server.Address,
  thrown: thrown instanceof Error ? thrown.constructor.name : typeof thrown,
  asked: tripwire.Asked,
  quoted: server.Sessions.flat().includes(plain),
  printed: inspect([thrown, logs], { depth: null, showHidden: true }),
};
await new Promise((resolve) => process.stderr.write('', resolve));
process.stdout.write(JSON.stringify(report), () => process.exit(0));
