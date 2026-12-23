import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { MethodNotImplemented } from '@spinajs/exceptions';
import { checkOptions } from '@spinajs/configuration';
import { fsOneDrive, IOnedriveConfig } from '../src/index.js';

chai.use(chaiAsPromised);

const PUBLIC_FILE_METHODS = [
  'download', 'upload', 'hash', 'metadata', 'read', 'readStream', 'write', 'writeStream', 'append',
  'exists', 'stat', 'dirExists', 'isDir', 'list', 'mkdir', 'rm', 'copy', 'move', 'rename',
  'zip', 'unzip', 'signedUrl', 'getSignedUrl',
];

const HOOKS = [
  'doDownload', 'doUpload', 'doRead', 'doReadStream', 'doWrite', 'doWriteStream', 'doAppend',
  'doExists', 'doDirExists', 'doStat', 'doIsDir', 'doList', 'doMkdir', 'doRm', 'doCopy', 'doMove', 'doRename',
  'doZip', 'doUnzip',
];

describe('fsOneDrive', () => {
  it('overrides no public file method', () => {
    for (const name of PUBLIC_FILE_METHODS) {
      expect(Object.prototype.hasOwnProperty.call(fsOneDrive.prototype, name), name).to.be.false;
    }
  });

  it('implements every abstract provider hook', () => {
    for (const name of HOOKS) {
      expect(Object.prototype.hasOwnProperty.call(fsOneDrive.prototype, name), name).to.be.true;
    }
  });

  it('rejects the operations OneDrive cannot offer with MethodNotImplemented', async () => {
    const od = new fsOneDrive(checkOptions(fsOneDrive, { tenantId: 't', clientId: 'c', clientSecret: 's', name: 'onedrive-unit', drive: 'd' } as IOnedriveConfig));
    expect(() => od.tmppath()).to.throw(MethodNotImplemented);
    expect(() => od.resolvePath('a.txt')).to.throw(MethodNotImplemented);
    await expect(od.signedUrl('a.txt')).to.be.rejectedWith(MethodNotImplemented);
    await expect(od.getSignedUrl('a.txt')).to.be.rejectedWith(MethodNotImplemented);
  });
});
