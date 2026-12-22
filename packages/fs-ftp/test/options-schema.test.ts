import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { Client } from 'basic-ftp';
import { checkOptions, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { InternalLogger } from '@spinajs/internal-logger';

import './common.js';
import { fsFTP, IFtpConfig } from '../src/index.js';

const quiet = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : () => undefined) });

// An entry as a config file or an environment variable gives it.
const check = (entry: object) => checkOptions(fsFTP, { service: 'fsFTP', name: 'ftp', ...entry } as unknown as IFtpConfig, 'fs.providers.0');

function refused(entry: object): InvalidConfiguration {
  try {
    check(entry);
  } catch (err) {
    expect(err).to.be.instanceOf(InvalidConfiguration);
    return err as InvalidConfiguration;
  }
  throw new Error('the entry was accepted');
}

const refusedPaths = (entry: object) => [...new Set(refused(entry).violations.map((v) => v.path))];

@OptionsSchema({
  type: 'object',
  required: ['partnerId'],
  properties: { partnerId: { type: 'string' }, port: { type: 'integer', default: 2121 } },
})
class fsFTPPartner extends fsFTP {}

describe('fsFTP – options schema', () => {
  afterEach(() => sinon.restore());

  it('fills the defaults', () => {
    expect(check({ host: 'ftp.example.test' })).to.deep.equal({ service: 'fsFTP', name: 'ftp', host: 'ftp.example.test', port: 21, secure: false, logVerbose: false });
  });

  it('refuses an entry without a host', () => {
    expect(refused({}).message).to.contain('fs.providers.0.host must have required property');
    expect(refused({}).message).to.contain('entry ftp, class fsFTP');
    expect(refusedPaths({ host: undefined })).to.deep.equal(['fs.providers.0.host']);
    expect(refusedPaths({ host: '' })).to.deep.equal(['fs.providers.0.host']);
  });

  it('accepts a login without user and password, for an anonymous server', () => {
    expect(check({ host: 'h', user: undefined, password: undefined })).to.include({ user: undefined, password: undefined });
  });

  it('keeps the port inside 1 to 65535', () => {
    expect(check({ host: 'h', port: 1 }).port).to.equal(1);
    expect(check({ host: 'h', port: 65535 }).port).to.equal(65535);
    for (const port of [0, 65536, 21.5, 'ftp', null]) {
      expect(refusedPaths({ host: 'h', port }), String(port)).to.deep.equal(['fs.providers.0.port']);
    }
  });

  it('converts strings from environment variables', () => {
    expect(check({ host: 'h', port: '2121', secure: 'true', logVerbose: 'false' })).to.include({ port: 2121, secure: true, logVerbose: false });
  });

  it('takes the three modes of secure and nothing else', () => {
    for (const secure of [true, false, 'implicit']) {
      expect(check({ host: 'h', secure }).secure).to.equal(secure);
    }
    for (const secure of ['explicit', null]) {
      expect(refusedPaths({ host: 'h', secure }), String(secure)).to.deep.equal(['fs.providers.0.secure']);
    }
  });

  it('never repeats the password in an error', () => {
    const error = refused({ port: 'x', user: 'reports', password: 's3cr3t-pass' });

    expect(`${error.message} ${JSON.stringify(error.violations)}`).not.to.contain('s3cr3t-pass');
  });

  it('checks a subclass against both schemas', () => {
    const partner = (entry: object) => checkOptions(fsFTPPartner, { name: 'partner', ...entry } as unknown as IFtpConfig);

    expect(partner({ host: 'h', partnerId: 'A-17' })).to.include({ port: 2121, secure: false, partnerId: 'A-17' });
    expect(() => partner({ host: 'h' })).to.throw(InvalidConfiguration, 'partnerId');
    expect(() => partner({ partnerId: 'A-17' })).to.throw(InvalidConfiguration, 'host');
  });

  it('warns about an undeclared key, and about none of the documented ones', () => {
    const warn = sinon.stub(InternalLogger, 'warn');

    check({ host: 'h', port: 990, user: 'acme', password: 'p', secure: 'implicit', logVerbose: false, provider: 'fs-temp' });
    sinon.assert.notCalled(warn);

    check({ host: 'h', pasword: 'p' });
    sinon.assert.calledOnce(warn);
    expect(warn.firstCall.args[0]).to.include({ path: 'fs.providers.0.pasword', suggestion: 'password' });
  });

  it('connects with the checked options', async () => {
    const access = sinon.stub(Client.prototype, 'access').resolves({ code: 220, message: '' });
    const ftp = new fsFTP(check({ host: 'ftps.bank.example', port: '990', user: 'acme', password: 'p', secure: 'implicit' }));
    Object.defineProperty(ftp, 'Logger', { value: quiet });

    await ftp.resolve();
    await ftp.dispose();

    sinon.assert.calledOnceWithExactly(access, { host: 'ftps.bank.example', port: 990, user: 'acme', password: 'p', secure: 'implicit' });
  });
});
