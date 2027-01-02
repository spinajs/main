import { randomBytes } from 'node:crypto';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn';
import { AUTHN_HTTP_CONFIGURATION_SCHEMA } from '@spinajs/authn-http';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import { FrameworkConfiguration } from '@spinajs/configuration';
import type { Configuration } from '@spinajs/configuration';
import type { Class, IContainer } from '@spinajs/di';
import { HOOKS_CONFIGURATION_SCHEMA } from '@spinajs/hooks';
import { HTTP_CONFIGURATION_SCHEMA } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../../src/options/schema.js';

/** `container` hands out `value` as `type`; `name` is the service name of a configured list such as `authn.mfa.steps`. */
export function provide(container: IContainer, type: Class<unknown>, value: unknown, name = ''): void {
  const factory = { [name]: () => value }[name];
  container.register(factory).as(type);
}

/** `configurationOf()` names an env always; this one reads it from the process, as an app does. */
function configurationOfProcess(config: Record<string, unknown>): Class<Configuration> {
  return class extends FrameworkConfiguration {
    protected override loadSources(): void {
      this.Sources = [];
    }

    protected override onLoad(): unknown {
      return config;
    }
  };
}

/** The process names no env in the cases of the enclosing describe. */
export function useNoAppEnv(): void {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ['APP_ENV', 'NODE_ENV']) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

/**
 * A child app with `authn` as its configuration and `services` in place of the registered ones. Without `env` the process
 * names it. Close it with `disposeTestApps`.
 */
export function oidcApp(env: string | undefined, authn: Record<string, unknown>, services: readonly (readonly [Class<unknown>, unknown])[], register?: (container: IContainer) => void): Promise<TestApp> {
  // The core refuses to boot in production without a cookie secret.
  const config = { authn, http: { cookie: { secret: randomBytes(24).toString('hex') } }, throttle: { service: 'MemoryThrottleStore' } };
  return createTestApp({
    scope: 'child',
    bootstrap: false,
    ...(env === undefined ? { configuration: configurationOfProcess(config) } : { config, env }),
    schemas: [HTTP_CONFIGURATION_SCHEMA, HOOKS_CONFIGURATION_SCHEMA, AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA],
    register: (c) => {
      services.forEach(([type, value]) => provide(c, type, value));
      register?.(c);
    },
  });
}
