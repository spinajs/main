import { disposeTestApps } from '@spinajs/testing';
import sinon from 'sinon';

import { AuthnAudit, AuthnEventListener } from '../../src/index.js';
import { bind, buildCore } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';

export interface Audited extends CoreParts {
  readonly audit: AuthnAudit;
}

/** Starts the services of the harness with `listeners` registered in their container; the case's stubs, clock and container go after it. */
export function useAudited(): (listeners: readonly AuthnEventListener[], opts?: CoreOptions) => Promise<Audited> {
  afterEach(async () => {
    sinon.restore();
    await disposeTestApps();
  });

  return async (listeners, opts = {}) => {
    const parts = await buildCore({}, { ...opts, register: (c) => listeners.forEach((listener, i) => bind(c, AuthnEventListener, `Listener${i}`, listener)) });
    return { ...parts, audit: await parts.child.resolve(AuthnAudit) };
  };
}
