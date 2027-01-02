import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-container-argument.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-container-argument', rule, {
  valid: [
    'class AuthnConfigCheck { @Autoinject(Container) protected Container: IContainer; run() {} }',
    // a factory or a hook the container calls
    'DI.register((container: IContainer) => new A(container)).as("A");',
    'function add(a: number, b: number) { return a + b; }',
    'const logFactory = (container: IContainer, name: string) => container.resolve(LOG, [name]); DI.register(logFactory).asToken(LOG);',
    'function modelFactory(_c: IContainer, model: Model) { return new model(); } container.register(modelFactory).asToken(MODEL);',
  ],
  invalid: [
    { code: 'export async function checkAuthnConfig(container: IContainer) {}', errors: [{ messageId: 'container' }] },
    { code: 'const section = (name: string, container: Container) => container.get(name);', errors: [{ messageId: 'container' }] },
    // a caller that forgets the argument gets the root
    { code: 'export function audit(container: IContainer = DI.RootContainer): AuditService { return container.get(AuditService); }', errors: [{ messageId: 'container' }] },
    { code: 'const limits = (domain?: string, container: IContainer = DI.RootContainer) => container.get(domain); use(limits);', errors: [{ messageId: 'container' }] },
  ],
});
