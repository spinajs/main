import { randomBytes } from 'node:crypto';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import type { Class, IContainer } from '@spinajs/di';
import { HOOKS_CONFIGURATION_SCHEMA } from '@spinajs/hooks';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../../src/options/schema.js';

/** `container` hands out `value` as `type`; `name` is the service name of a configured list such as `authn.mfa.steps`. */
export function provide(container: IContainer, type: Class<unknown>, value: unknown, name = ''): void {
  const factory = { [name]: () => value }[name];
  container.register(factory).as(type);
}

/** A child app with `authn` as its configuration and `services` in place of the registered ones. Close it with `disposeTestApps`. */
export function oidcApp(env: string, authn: Record<string, unknown>, services: readonly (readonly [Class<unknown>, unknown])[], register?: (container: IContainer) => void): Promise<TestApp> {
  return createTestApp({
    scope: 'child',
    bootstrap: false,
    env,
    schemas: [HOOKS_CONFIGURATION_SCHEMA, AUTHN_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA],
    // The core refuses to boot in production without a cookie secret.
    config: { authn, http: { cookie: { secret: randomBytes(24).toString('hex') } } },
    register: (c) => {
      services.forEach(([type, value]) => provide(c, type, value));
      register?.(c);
    },
  });
}
