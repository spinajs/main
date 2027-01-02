import * as chai from 'chai';
import 'mocha';
import * as util from '@spinajs/util';

import { AUTHN_FAILURE_BODY, CLI_ACTOR, PASSWORD_HARD_CAP, backoffDelayMs, cliContext, sameRef } from '../../src/contracts/index.js';

const expect = chai.expect;

describe('shared authn contracts', () => {
  it('sameRef compares type and id only', () => {
    expect(sameRef({ type: 'user', id: '1' }, { type: 'user', id: '1' })).to.eq(true);
    expect(sameRef({ type: 'user', id: '1' }, { type: 'service', id: '1' })).to.eq(false);
    expect(sameRef({ type: 'user', id: '1' }, { type: 'user', id: '2' })).to.eq(false);
  });

  it('the CLI actor is a frozen system principal and its context names the CLI', () => {
    expect(CLI_ACTOR).to.deep.eq({ type: 'system', id: 'cli' });
    expect(Object.isFrozen(CLI_ACTOR)).to.eq(true);
    const ctx = cliContext();
    expect(ctx).to.include({ purpose: 'request', userAgent: 'spinajs-cli' });
    expect(ctx.now).to.be.instanceOf(Date);
    expect(cliContext()).to.not.eq(ctx);
  });

  it('the failure body carries the code and the message, frozen', () => {
    expect(JSON.parse(JSON.stringify(AUTHN_FAILURE_BODY))).to.deep.eq({ error: { code: 'E_AUTH_FAILED', message: 'login or password incorrect' }, message: 'login or password incorrect' });
    expect(Object.isFrozen(AUTHN_FAILURE_BODY)).to.eq(true);
    expect(Object.isFrozen(AUTHN_FAILURE_BODY.error)).to.eq(true);
  });

  it('the password hard cap is 1024', () => {
    expect(PASSWORD_HARD_CAP).to.eq(1024);
  });

  it('backoffDelayMs is the one of @spinajs/util', () => {
    expect(backoffDelayMs).to.eq(util.backoffDelayMs);
  });
});
