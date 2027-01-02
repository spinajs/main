import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-query-in-controller.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-query-in-controller', rule, {
  valid: [
    "class A extends BaseController { @Get(':key') async one(@Param() key: string) { return new Ok(await this.Metadata.getByKey(key)); } }",
    "class UserService { find(uuid: string) { return userModel().query().where('Uuid', uuid).first(); } }",
    // no model
    'class A extends BaseController { @Get() async ready() { const event = REFUSED_EVENT.get(action); const own = new Map().get(event); return Promise.all([this.a(), own]); } }',
  ],
  invalid: [
    { code: "class Users extends BaseController { @Get(':user') async one(@Param() user: string) { return userModel().query().where('Uuid', user).first(); } }", errors: [{ messageId: 'query' }] },
    { code: "class ConfigurationController extends BaseController { private entry(slug: string) { return this.runAs(() => DbConfig.where('Slug', slug).first()); } }", errors: [{ messageId: 'query' }] },
  ],
});
