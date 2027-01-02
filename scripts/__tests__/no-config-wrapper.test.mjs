import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-config-wrapper.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const error = (path) => [{ messageId: 'wrapper', data: { path } }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-config-wrapper', rule, {
  valid: [
    "class Plans { @Config('authz.orm.domain') protected Domain: string; }",
    "const options = { every: () => cfg('upload.sweeper.every') };",
    "function domains() { const name = cfg('authz.orm.domain'); return name === 'root' ? [] : [name]; }",
    "const first = (cache: Map<string, string>) => cache.get('first');",
    "function read(path: string) { return cfg(path); }",
    // Reported by no-di-in-function.
    "const sweepEvery = () => DI.get(Configuration)?.get('idempotency.sweepEvery');",
  ],
  invalid: [
    { code: "export function ormDomain(): string { return cfg<string>('authz.orm.domain'); }", errors: error("'authz.orm.domain'") },
    { code: "const cookieConfig = (config: Configuration) => config.get<ISessionCookieConfig>('authn.session.cookie');", errors: error("'authn.session.cookie'") },
    { code: "const session = () => cfg(['authz', 'orm', 'rls', 'session']);", errors: error("['authz', 'orm', 'rls', 'session']") },
  ],
});
