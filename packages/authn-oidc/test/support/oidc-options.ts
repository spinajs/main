import { authnAppEnv } from '@spinajs/authn/env';
import type { Configuration } from '@spinajs/configuration';
import { NewInstance } from '@spinajs/di';

import type { OidcProviderOptions } from '../../src/options/options.js';
import { OidcProviders } from '../../src/providers.js';
import { oidcApp } from './oidc-app.js';

/** Reads one provider at a time: the boot of `OidcProviders` reads all and stops at the first one it refuses. */
@NewInstance()
class ProviderReader extends OidcProviders {
  public override async resolve(): Promise<void> {
    this.env = authnAppEnv(this.Configuration);
  }

  public optionsFor(name: string): OidcProviderOptions {
    return this.optionsOf(name, this.Oidc.providers[name]);
  }
}

interface ReadOptions {
  readonly env?: string;
  /** The global switches; default both on, so nothing is warned about. */
  readonly linking?: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  /** Changes the configuration after the schema has taken it. */
  readonly edit?: (config: Configuration) => void;
}

/** The options an app in `env` makes of each of `providers`, which the schema has taken. Close the app with `disposeTestApps`. */
export async function readProviders(providers: Record<string, unknown>, o: ReadOptions = {}): Promise<(name: string) => OidcProviderOptions> {
  const app = await oidcApp(o.env ?? 'production', { linking: o.linking ?? { jit: true, byVerifiedEmail: true }, oidc: { providers } }, []);
  o.edit?.(app.config);
  const reader = await app.resolve(ProviderReader);
  return (name) => reader.optionsFor(name);
}
