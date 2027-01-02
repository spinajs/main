import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import type { Class, IContainer } from '@spinajs/di';
import { HOOKS_CONFIGURATION_SCHEMA } from '@spinajs/hooks';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../../src/options/schema.js';

/** `container` hands out `value` as `type`. */
export const provide = (container: IContainer, type: Class<unknown>, value: unknown): void => void container.register(() => value).as(type);

/** A child app with `authn` as its configuration and `services` in place of the registered ones. Close it with `disposeTestApps`. */
export function oidcApp(env: string, authn: Record<string, unknown>, services: readonly (readonly [Class<unknown>, unknown])[]): Promise<TestApp> {
  return createTestApp({
    scope: 'child',
    bootstrap: false,
    env,
    schemas: [HOOKS_CONFIGURATION_SCHEMA, AUTHN_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA],
    config: { authn },
    register: (c) => services.forEach(([type, value]) => provide(c, type, value)),
  });
}
