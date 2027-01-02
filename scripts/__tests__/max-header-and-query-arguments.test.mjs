import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/max-header-and-query-arguments.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('max-header-and-query-arguments', rule, {
  valid: [
    'class A { @Get() list(@QueryField() query: RunsQuery, @Header("accept") accept: string, @Header("sec-fetch-mode") mode: string) {} }',
    'class A { @Get() list(@Query() from?: string, @Query() to?: string, @Query() page = 1) {} }',
    // no action
    'class A { build(@Header("a") a: string, @Header("b") b: string, @Header("c") c: string) {} }',
  ],
  invalid: [
    { code: 'class A { @Get() list(@Query() parentId?: string, @Query() root?: boolean, @Query() page = 1, @Query() size = 20) {} }', errors: [{ messageId: 'Query', data: { count: 4, max: 3 } }] },
    { code: 'class A { @Get() begin(@Header("user-agent") agent: string, @Header("host") host: string, @Header("accept") accept: string) {} }', errors: [{ messageId: 'Header', data: { count: 3, max: 2 } }] },
  ],
});
