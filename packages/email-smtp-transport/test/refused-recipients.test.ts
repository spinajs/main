import 'mocha';
import { expect } from 'chai';

import { EmailSenderSmtp } from '../src/index.js';
import { FakeSmtpServer } from './fake-smtp-server.js';
import { configure, LogCall } from './proxy-attempt.js';
import { smtpOptions } from './smtp-options.js';

const ACCEPTED = 'alice@example.invalid';
const REFUSED = 'typo@example.invalid';

describe('smtp transport - recipients the server refuses', () => {
  const server = new FakeSmtpServer();

  before(async () => {
    await server.listen('127.0.0.1');
    server.RefusedRecipients = [REFUSED];
    await configure();
  });

  after(() => server.close());

  async function send(to: string[]): Promise<LogCall[]> {
    const logs: LogCall[] = [];
    const record = (level: string) => (...args: unknown[]) => void logs.push({ level, args });
    const sender = new EmailSenderSmtp(smtpOptions({ host: '127.0.0.1', port: server.Port, resilience: { retries: 0, timeout: 5000 } }));
    Object.defineProperty(sender, 'Log', { value: Object.fromEntries(['trace', 'info', 'success', 'warn', 'error'].map((level) => [level, record(level)])) });
    await sender.resolve();
    await sender.send({ to, from: 'orders@example.invalid', subject: 'Your order', connection: 'orders-mail', text: 'hello' });
    return logs;
  }

  it('warns with the count when some are refused, and names them at trace only', async () => {
    const logs = await send([ACCEPTED, REFUSED]);

    const warnings = logs.filter((call) => call.level === 'warn');
    expect(warnings).to.have.length(1);
    expect(warnings[0].args[0]).to.include({ connection: 'orders-mail', refused: 1, accepted: 1 });
    expect(logs.find((call) => call.level === 'trace')?.args[0]).to.deep.include({ refused: [REFUSED] });
    expect(JSON.stringify(logs.filter((call) => call.level !== 'trace'))).to.not.contain(REFUSED);
  });

  it('does not warn when every recipient is accepted', async () => {
    expect((await send([ACCEPTED])).filter((call) => call.level === 'warn')).to.deep.equal([]);
  });
});
