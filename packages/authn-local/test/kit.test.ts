import 'mocha';
import { runAuthnBehaviour, runStrategyConformance, timingDefaults, timingTimeoutMs } from '@spinajs/authn-testing';
import type { StrategySubject } from '@spinajs/authn-testing';

import { LocalPasswordStrategy } from '../src/strategy.js';
import { startLogin } from './support/login-app.js';

// Sized for a loaded host where one argon2 verify takes up to 500 ms; the kit's flat 600 s timed out there.
const TIMING_TIMEOUT_MS = timingTimeoutMs(timingDefaults(), 500);

const KNOWN = { login: 'conformance@example.test', password: 'Conformance-Pass-1' };

async function localStrategySubject(): Promise<StrategySubject> {
  const app = await startLogin();
  await app.seed.user(KNOWN);
  let n = 0;
  return {
    strategy: await app.container.resolve<LocalPasswordStrategy>(LocalPasswordStrategy),
    valid: async () => ({ kind: 'password', ...KNOWN }),
    invalid: async () => ({ kind: 'password', login: KNOWN.login, password: `Wrong-Pass-${++n}x` }),
    unknown: async () => ({ kind: 'password', login: `nobody-${++n}@example.test`, password: `Wrong-Pass-${n}x` }),
    secretsOf: (c) => [(c as unknown as { password: string }).password],
    sessions: { count: async () => (await app.sessionStorage.storedKeys()).length },
    events: app.events,
    dispose: app.dispose,
  };
}

describe('authn-local kit acceptance', () => {
  runAuthnBehaviour(['A02'], (ctx) => startLogin(ctx.config.authn), {
    claim: ['A02/local'],
    facets: ['A02/local'],
    timeoutMs: TIMING_TIMEOUT_MS,
    title: 'authn behaviour (authn-local)',
  });

  runStrategyConformance(localStrategySubject, { title: 'LocalPasswordStrategy conformance', timeoutMs: TIMING_TIMEOUT_MS });
});
