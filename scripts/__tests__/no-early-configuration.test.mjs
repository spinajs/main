import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-early-configuration.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const bootstrapper = (body) => `class TelemetryBootstrapper extends Bootstrapper { public async bootstrap() { ${body} } }`;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-early-configuration', rule, {
  valid: [
    bootstrapper("this.Container.once('di.resolved.Configuration', (_container, cfg) => this.start(cfg));"),
    bootstrapper('const cfg = this.Container.isResolved(Configuration, false) ? this.Container.get(Configuration) : null;'),
    bootstrapper("this.Container.once('di.resolved.Orm', async () => { await this.Container.resolve(Configuration); });"),
    `async function load(c) { await c.resolve(Configuration); } ${bootstrapper("this.Container.once('di.resolved.Orm', () => load(this.Container));")}`,
    'class Report extends AsyncService { public async resolve() { await this.Container.resolve(Configuration); } }',
  ],
  invalid: [
    { code: bootstrapper('const cfg = await this.Container.resolve(Configuration);'), errors: [{ messageId: 'early' }] },
    {
      code: `export async function registerJwsSigner(container) { await container.resolve(Configuration); }\n${bootstrapper('await registerJwsSigner(this.Container);')}`,
      errors: [{ messageId: 'early', line: 2 }],
    },
  ],
});
