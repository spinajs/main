import 'mocha';
import { bites, throttleParams } from '@spinajs/authn-testing';
import type { HarnessFactory } from '@spinajs/authn-testing';

import { MemoryAuthnThrottle } from '../../src/index.js';
import type { ThrottleParams } from '../../src/index.js';
import { AccountIpGates, ChecksBeforeCounting, CountsRefused, DoublesTooEarly, Lockout, NoCap, NoIdleReset, SuccessClearsIp } from './throttle-mutants.js';

const withThrottle =
  (Throttle: new (p: ThrottleParams) => MemoryAuthnThrottle): HarnessFactory =>
  (ctx) => {
    const params = throttleParams(ctx.config);
    return { throttle: { throttle: new Throttle(params), params } };
  };

const SCHEDULE = 'A06 the login account key follows the backoff schedule';
const OWNER = 'A06 SR-05 attacker cannot lock the owner out';

describe('throttle mutation checks', function () {
  this.timeout(120_000);

  const fails = (fault: string, Mutant: new (p: ThrottleParams) => MemoryAuthnThrottle, title: string) => it(`${fault} fails: ${title}`, () => bites(title, withThrottle(MemoryAuthnThrottle), withThrottle(Mutant)));

  fails('a check apart from the count', ChecksBeforeCounting, 'A05 SR-05 parallel burst verifies only free attempts');
  fails('a count of refused attempts', CountsRefused, 'A05 a refused attempt is neither counted nor delays later slots');
  fails('a count of refused attempts', CountsRefused, SCHEDULE);
  fails('a first delay twice as long', DoublesTooEarly, SCHEDULE);
  fails('a delay without a cap', NoCap, SCHEDULE);
  fails('a delay without a cap', NoCap, OWNER);
  fails('a lock', Lockout, SCHEDULE);
  fails('a lock', Lockout, OWNER);
  fails('a success that clears the whole ip key', SuccessClearsIp, "A06 a success on an own account leaves other accounts' failures on the ip key");
  fails('an idle key that keeps its count', NoIdleReset, 'A06 a key idle for resetAfterSeconds starts from zero');
  fails('an account-ip key that delays', AccountIpGates, 'A06 account-ip gates nothing');
});
