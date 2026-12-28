import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import '@spinajs/log';
import { InternalLoggerProxy } from '@spinajs/internal-logger';
import { CommanderError } from 'commander';
import { reportFatal, resolveCliLog } from '../src/cliLog.js';

describe('reportFatal', () => {
  it('writes a failure to stderr', async () => {
    const lines: string[] = [];
    await reportFatal(new Error('boom'), (line) => lines.push(line));
    expect(lines).to.deep.equal(['boom']);
  });

  it('gives the logger the error itself and a text that does not repeat its message', async () => {
    const failure = new Error('cannot copy', { cause: new Error('access denied') });
    const error = sinon.stub(resolveCliLog(), 'error');
    try {
      await reportFatal(failure, () => undefined);
      expect(error.args).to.deep.equal([[failure, 'Command failed']]);
    } finally {
      error.restore();
    }
  });

  it('leaves a commander error to the writeErr that already printed it', async () => {
    const lines: string[] = [];
    await reportFatal(new CommanderError(1, 'commander.unknownOption', 'unknown option'), (line) => lines.push(line));
    expect(lines).to.deep.equal([]);
  });
});

describe('resolveCliLog', () => {
  it('falls back to InternalLoggerProxy when no Log implementation is registered', () => {
    const log = resolveCliLog(() => false);

    expect(log).to.be.instanceOf(InternalLoggerProxy);
    expect(() => log.success('welcome')).to.not.throw();
    expect(() => log.error('boom')).to.not.throw();
  });

  it('resolves the registered logger when an implementation is available', () => {
    // @spinajs/log is imported above, which registers the Log factory in DI
    const log = resolveCliLog();

    expect(log.success).to.be.a('function');
    expect(log.error).to.be.a('function');
  });
});
