import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { checkOptions, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { ILogEntry, Log } from '@spinajs/log-common';
import { fsOneDrive } from '../src/index.js';
import { boot } from './support/boot.js';

const SECRET = 'hunter2-secret';
const ENTRY = { service: 'fsOneDrive', name: 'documents', tenantId: 'tenant', clientId: 'client', clientSecret: SECRET, drive: 'drive-1' };

@OptionsSchema({
  type: 'object',
  required: ['user'],
  properties: { user: { type: 'string', minLength: 1 }, uploadFragmentSize: { type: 'integer', default: 327680 } },
})
class fsUserDrive extends fsOneDrive {}

function refusal(options: object, type: typeof fsOneDrive = fsOneDrive): InvalidConfiguration {
  try {
    checkOptions(type, options, 'fs.providers.1');
  } catch (err) {
    expect(err).to.be.instanceOf(InvalidConfiguration);
    return err as InvalidConfiguration;
  }
  throw new Error('the options were accepted');
}

const refusedKeys = (options: object, type?: typeof fsOneDrive) => refusal(options, type).violations.map((v) => v.path);

describe('fsOneDrive options schema', function () {
  this.timeout(15000);

  afterEach(() => sinon.restore());

  it('fills in the defaults and leaves the entry alone', () => {
    const entry = { ...ENTRY };
    expect(checkOptions(fsOneDrive, entry)).to.deep.equal({ ...ENTRY, debug: false, simpleUploadLimit: 4 * 1024 * 1024, uploadFragmentSize: 10 * 1024 * 1024 });
    expect(entry).to.deep.equal(ENTRY);
  });

  for (const key of ['tenantId', 'clientId', 'clientSecret']) {
    it(`refuses an entry with a missing, unset or empty ${key}`, () => {
      const { [key]: _omitted, ...without } = ENTRY as Record<string, string>;
      for (const entry of [without, { ...ENTRY, [key]: undefined }, { ...ENTRY, [key]: null }, { ...ENTRY, [key]: '' }]) {
        expect(refusedKeys(entry)).to.deep.equal([`fs.providers.1.${key}`]);
      }
    });
  }

  it('accepts an entry without a drive, for a subclass with another root', () => {
    expect(checkOptions(fsOneDrive, { ...ENTRY, drive: undefined }).drive).to.equal(undefined);
    expect(checkOptions(fsOneDrive, { ...ENTRY, drive: '' }).drive).to.equal('');
  });

  it('accepts the smallest and the largest upload sizes', () => {
    for (const sizes of [
      { simpleUploadLimit: 0, uploadFragmentSize: 327680 },
      { simpleUploadLimit: 250_000_000, uploadFragmentSize: 60 * 1024 * 1024 - 327680 },
    ]) {
      expect(checkOptions(fsOneDrive, { ...ENTRY, ...sizes })).to.include(sizes);
    }
  });

  it('refuses upload sizes Graph does not accept', () => {
    for (const uploadFragmentSize of [0, -327680, 1000, 327681, 327680.5, 60 * 1024 * 1024]) {
      expect(new Set(refusedKeys({ ...ENTRY, uploadFragmentSize })), String(uploadFragmentSize)).to.deep.equal(new Set(['fs.providers.1.uploadFragmentSize']));
    }
    for (const simpleUploadLimit of [-1, 1.5, 250_000_001]) {
      expect(new Set(refusedKeys({ ...ENTRY, simpleUploadLimit })), String(simpleUploadLimit)).to.deep.equal(new Set(['fs.providers.1.simpleUploadLimit']));
    }
  });

  it('converts strings from environment variables', () => {
    const checked = checkOptions(fsOneDrive, { ...ENTRY, simpleUploadLimit: '1024', uploadFragmentSize: '655360', debug: 'false' });
    expect(checked).to.include({ simpleUploadLimit: 1024, uploadFragmentSize: 655360, debug: false });
  });

  it('checks a subclass against its own schema too', () => {
    const { drive: _omitted, ...entry } = ENTRY;
    expect(refusedKeys(entry, fsUserDrive)).to.deep.equal(['fs.providers.1.user']);
    expect(refusedKeys({ ...entry, user: 'jane', clientId: '' }, fsUserDrive)).to.deep.equal(['fs.providers.1.clientId']);
    expect(checkOptions(fsUserDrive, { ...entry, user: 'jane' })).to.include({ user: 'jane', uploadFragmentSize: 327680, simpleUploadLimit: 4 * 1024 * 1024 });
  });

  it('names the entry in the error, never the secret', () => {
    const error = refusal({ ...ENTRY, tenantId: '', uploadFragmentSize: SECRET });
    expect(error.message).to.contain('documents').and.to.contain('fsOneDrive');
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${JSON.stringify(error.violations)}`).to.not.contain(SECRET);
  });

  it('warns about a misspelled key only', async () => {
    await boot();
    const write = sinon.spy(DI.resolve<Log>('__log__', ['Configuration']), 'write');
    const warned = () => write.args.map(([entry]) => (entry as ILogEntry).Variables.path);

    checkOptions(fsOneDrive, { ...ENTRY, provider: 'fs-temp', debug: true, simpleUploadLimit: 1024, uploadFragmentSize: 327680 }, 'fs.providers.1');
    checkOptions(fsUserDrive, { ...ENTRY, provider: 'fs-temp', user: 'jane' }, 'fs.providers.2');
    expect(warned()).to.deep.equal([]);

    checkOptions(fsOneDrive, { ...ENTRY, simpleUploadLimt: 1024 }, 'fs.providers.3');
    expect(warned()).to.deep.equal(['fs.providers.3.simpleUploadLimt']);
  });
});
