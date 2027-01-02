import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { FakeIdentityStore, MemoryPasswordCredentialStore, UnsupportedConfig, fakeSeedPort } from '@spinajs/authn-testing';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { ConfigOverrides, Harness, HarnessContext, SeedPort } from '@spinajs/authn-testing';

import '../../src/generator.js';
import { NoTokenProfilesPolicy } from '../../src/service/index.js';
import { connection, insertUserRow } from './app.js';
import { tokenServiceOver } from './services.js';

const SUPPORTED = ['authn.token.maxTtlDays', 'authn.token.agentMaxTtlMinutes'];

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return [prefix];
  }
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

function leafValue(config: ConfigOverrides, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], config);
}

/**
 * Tokens and seed over the app of `useTokenApp()`, which puts the configuration back after each case. Each case gets a
 * fresh identity store and an empty token table.
 */
export async function tokenHarness(ctx: HarnessContext): Promise<Harness> {
  const unsupported = leafKeys(ctx.config).filter((k) => k !== '' && !SUPPORTED.includes(k));
  if (unsupported.length > 0) {
    throw new UnsupportedConfig(unsupported);
  }

  await connection().del().from('rbac_access_tokens').where(true);

  for (const path of SUPPORTED) {
    const value = leafValue(ctx.config, path);
    if (value !== undefined) {
      DI.get(Configuration)!.set(path, value);
    }
  }

  const identities = new FakeIdentityStore();
  const base = fakeSeedPort(identities, new MemoryPasswordCredentialStore());
  const seed: SeedPort = {
    async user(spec) {
      const ref = await base.user(spec);
      await insertUserRow(ref.id);
      return ref;
    },
    setStatus: (id, status) => base.setStatus(id, status),
  };

  return {
    tokens: await tokenServiceOver({ identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]) }),
    seed,
    dispose: () => Promise.resolve(),
  };
}
