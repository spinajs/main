import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { join, normalize, resolve } from 'path';
import { expect } from 'chai';
import _ from 'lodash';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { DI } from '@spinajs/di';
import '@spinajs/fs';
import '@spinajs/templates-handlebars';
import '@spinajs/templates-pug';

import servers from './config.js';
import { EmailSenderSmtp } from '../src/index.js';
import { smtpOptions } from './smtp-options.js';
import { FsBootstrapper, fs } from '@spinajs/fs';
import { UnexpectedServerError } from '@spinajs/exceptions';

chai.use(chaiAsPromised);

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      system: {
        dirs: {
          templates: [dir('./templates')],
          locales: [dir('./locales')],
        },
      },
      email: {
        templateFs: '',
        connections: servers,
      },
      fs: {
        default: 'fs-local',
        providers: [
          {
            service: 'fsNative',
            name: 'fs-local',
            basePath: dir('./files'),
          },
          {
            service: 'fsNative',
            name: 'fs-template',
            basePath: dir('./templates'),
          },
        ],
      },
      intl: {
        defaultLocale: 'pl',

        // supported locales
        locales: ['en'],
      },
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
            layout: '${datetime} ${level} ${message} ${error} duration: ${duration} (${logger})',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

export function mergeArrays(target: any, source: any) {
  if (_.isArray(target)) {
    return target.concat(source);
  }
}

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

async function email() {
  return DI.resolve(EmailSenderSmtp, servers.map((server) => smtpOptions(server)));
}

async function email2() {
  return DI.resolve(EmailSenderSmtp, [
    smtpOptions({
      name: 'test',
      host: 'smtp.mailtrap.io',
      port: 2525,
      user: 'ddd',
      password: '222',
    }),
  ]);
}

describe('smtp email transport', function () {
  this.timeout(20000);
  before(() => {
    DI.register(ConnectionConf).as(Configuration);
  });

  after(() => {
    DI.unregister(ConnectionConf);
  });

  beforeEach(async () => {
    DI.clearCache();

    const b = await DI.resolve(FsBootstrapper);
    await b.bootstrap();

    await DI.resolve(Configuration);
  });

  it('Should connect to test email server', async () => {
    await email();
  });

  it('Should throw when cannot connect', async () => {
    await expect(email2()).to.be.rejectedWith(UnexpectedServerError);
  });

  it('Should send text email', async () => {
    const e = await email();

    await e.send({
      to: ['test@spinajs.com'],
      from: 'test@spinajs.com',
      subject: 'test email - text email',
      connection: 'test',
    });
  });

  it('Should send email with pug template', async () => {
    const e = await email();
    const f = await DI.resolve<fs>('__file_provider__', ['fs-template']);
    const file = await f.download('test.pug');

    await e.send({
      to: ['test@spinajs.com'],
      from: 'test@spinajs.com',
      subject: 'test email - pug template',
      connection: 'test',
      model: {
        hello: 'world',
      },
      template: file,
    });
  });

  it('Should send email with handlebar template', async () => {
    const e = await email();

    await e.send({
      to: ['test@spinajs.com'],
      from: 'test@spinajs.com',
      subject: 'test email - handlebar template',
      connection: 'test',
      model: {
        hello: 'world',
      },
      template: 'test.handlebars',
    });
  });

  it('Should send email with attachements', async () => {
    const e = await email();

    await e.send({
      to: ['test@spinajs.com'],
      from: 'test@spinajs.com',
      subject: 'test email - with attachements',
      connection: 'test',
      text: 'test attachement',
      attachements: [
        {
          name: 'test.txt',
          path: './test.txt',
        },
      ],
    });
  });

  it('should sent email template with lang', async () => {
    const e = await email();

    await e.send({
      to: ['test@spinajs.com'],
      from: 'test@spinajs.com',
      subject: 'test email - language support',
      connection: 'test',
      model: {
        hello: 'world',
      },
      template: 'test-lang.pug',
      lang: 'en',
    });
  });

  it('Should send to multiple receipents', async () => {
    const e = await email();

    await e.send({
      to: ['test@spinajs.com', 'test2@spinaje.com'],
      from: 'test@spinajs.com',
      subject: 'test email - multiple receipents',
      connection: 'test',
      text: 'test attachement',
    });
  });
});
