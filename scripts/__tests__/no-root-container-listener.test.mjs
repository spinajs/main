import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-root-container-listener.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-root-container-listener', rule, {
  valid: [
    "class A { start() { this.Container.once('di.resolved.Configuration', create); } }",
    // Registered and declared at import time, always in the root.
    "DI.on('di.registered.TenantDataPart', () => recorder.registered());",
    'DI.on(`di.registered.${CONFIGURATION_PROPERTY.key}`, listener);',
    'DI.emit(TENANT_MODEL_DECLARED, target);',
    "DI.off('http.server.closing', this.onHttpClosing);",
  ],
  invalid: [
    { code: "DI.on('di.resolved.CacheService', (container: IContainer) => container.resolve(RecentBumps));", errors: [{ messageId: 'root' }] },
    { code: "class A { async resolve() { DI.on('http.server.closing', this.onHttpClosing); } }", errors: [{ messageId: 'root' }] },
    { code: "class A { async resolve() { DI.RootContainer.once('http.server.listening', this.onListening); } }", errors: [{ messageId: 'root' }] },
    { code: 'DI.emit(CONFIGURATION_DB_CHANGED_EVENT, slug, previous, next);', errors: [{ messageId: 'root' }] },
  ],
});
