import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-request-value-function.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-request-value-function', rule, {
  valid: [
    "class A { @Get('a') async list(@ActiveSession() session: Session) { const rows = await this.Keys.list(session.identity); } }",
    // loads data, takes nothing apart
    "class A { @Get('a') async get(@Param() id: string) { const row = await rowFor('read', () => query(id)); } }",
    'class A { @Get() async a(@Query() q: Filter) { const now = clock(); } }',
    // no action
    'class A { run(client: Client) { const session = activeSessionOf(client); } }',
  ],
  invalid: [
    { code: 'class A { @Get() async a(@ClientContext() client: Client) { const session = activeSessionOf(client); } }', errors: [{ messageId: 'value', data: { name: 'activeSessionOf' } }] },
    { code: "class A { @Post('a') async a(@Body() body: Login, @ClientContext() client: Client) { const fresh = await freshAuthOrAnswer(this.Container, client, body.password); } }", errors: [{ messageId: 'value', data: { name: 'freshAuthOrAnswer' } }] },
  ],
});
