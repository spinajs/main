import { expect } from 'chai';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { IOFail } from '@spinajs/exceptions';
import { IEmail } from '@spinajs/email';

import { EmailSenderSmtp } from '../src/index.js';
import { smtpOptions } from './smtp-options.js';

chai.use(chaiAsPromised);

const noopLog = new Proxy({}, { get: () => () => undefined }) as any;

/**
 * A bare sender as in resilience.test.ts: no SMTP connection, a fake transporter recording the options, and an
 * unregistered default filesystem, so any read through getFs fails with IOFail.
 */
function makeSender() {
  const sent: any[] = [];
  const sender = new EmailSenderSmtp(smtpOptions({ name: 'test', host: 'localhost', port: 25, resilience: { retries: 0, timeout: 1000 } }));
  Object.defineProperty(sender, 'Log', { value: noopLog, writable: true, configurable: true });
  Object.defineProperty(sender, 'DefaultFileProvider', { value: 'not-registered', configurable: true });
  (sender as any).Transporter = { sendMail: async (options: any) => (sent.push(options), { messageId: 'ok' }) };
  (sender as any).SendPipeline = (sender as any).buildSendPipeline();
  return { sender, sent };
}

const mailWith = (attachements: IEmail['attachements']): IEmail => ({ to: ['recipient@spinajs.com'], from: 'sender@spinajs.com', subject: 'attachments', connection: 'test', text: 'hello', attachements });

describe('smtp attachments', () => {
  it('sends the file the email service already read and does not read the path again', async () => {
    const { sender, sent } = makeSender();

    await sender.send(mailWith([{ name: 'a.txt', path: 'docs/a.txt', provider: 'not-registered', cid: 'img', file: '/local/uploads/docs/a.txt' }]));

    expect(sent).to.have.length(1);
    expect(sent[0].attachments).to.deep.equal([{ cid: 'img', filename: 'a.txt', path: '/local/uploads/docs/a.txt' }]);
  });

  it('reads an attachment without file through its filesystem', async () => {
    const { sender, sent } = makeSender();

    await expect(sender.send(mailWith([{ name: 'a.txt', path: 'docs/a.txt' }]))).to.be.rejectedWith(IOFail);
    expect(sent).to.have.length(0);
  });
});

describe('smtp templates', () => {
  function templateSender(defaultTemplateFs: unknown) {
    const models: any[] = [];
    const { sender } = makeSender();
    sender.Options.templates = { defaults: { product: 'Example', greeting: 'Hello' } };
    (sender as any).defaultTemplateFs = defaultTemplateFs;
    (sender as any).Templates = { render: async (_file: string, model: unknown) => (models.push(model), '<p>hi</p>') };
    return { sender, models };
  }

  it('lets the model of the mail override the connection template defaults', async () => {
    const { sender, models } = templateSender({ Name: 'templates', download: async (path: string) => `/tmp/${path}` });

    await sender.send({ ...mailWith(undefined), template: 'welcome.pug', model: { greeting: 'Hi Alice' } });

    expect(models).to.deep.equal([{ product: 'Example', greeting: 'Hi Alice' }]);
  });

  it('rejects a string template with IOFail when no template filesystem is configured', async () => {
    const { sender, models } = templateSender(undefined);

    await expect(sender.send({ ...mailWith(undefined), template: 'welcome.pug' })).to.be.rejectedWith(IOFail);
    expect(models).to.have.length(0);
  });
});
