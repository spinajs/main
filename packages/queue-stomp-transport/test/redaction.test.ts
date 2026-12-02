import 'mocha';
import { expect } from 'chai';

import { reasonOf, withoutPasscode } from '../src/redaction.js';

const HOST = 'ws://broker:61614/stomp';

describe('stomp transport - redaction', () => {
  it('masks the passcode header of a printed CONNECT frame', () => {
    expect(withoutPasscode('>>> CONNECT\nlogin:app\npasscode:s3cr3t\n\n')).to.equal('>>> CONNECT\nlogin:app\npasscode:***\n\n');
  });

  it('masks a passcode header whose value carries a CR', () => {
    expect(withoutPasscode('passcode:ab\rcd\nnext:1')).to.equal('passcode:***\nnext:1');
  });

  it('masks every configured secret of 4 or more characters, the longest first', () => {
    expect(reasonOf('login admin with adminpass failed', HOST, ['admin', 'adminpass', undefined])).to.equal('login *** with *** failed');
  });

  it('leaves a secret shorter than 4 characters readable', () => {
    expect(reasonOf('user abc refused', HOST, ['abc'])).to.equal('user abc refused');
  });

  it('gives a fixed reason for a thrown value with no string form', () => {
    expect(reasonOf(Object.create(null), HOST, [])).to.equal('a thrown value that cannot be printed');
  });
});
