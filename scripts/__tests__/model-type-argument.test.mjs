import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/model-type-argument.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('model-type-argument', rule, {
  valid: [
    'export class RunModel extends ModelBase<RunModel> {}',
    // An abstract base passes its own parameter on.
    'export abstract class UserBase<T> extends ModelBase<T> {}',
    'export class User extends UserBase<User> {}',
  ],
  invalid: [
    {
      code: "@Connection('scheduler') @Model('run') export class RunModel extends ModelBase { Id: string; }",
      output: "@Connection('scheduler') @Model('run') export class RunModel extends ModelBase<RunModel> { Id: string; }",
      errors: [{ messageId: 'missing', data: { name: 'RunModel', self: 'RunModel' } }],
    },
    {
      code: 'export class JobModel<T = unknown> extends ModelBase {}',
      output: 'export class JobModel<T = unknown> extends ModelBase<JobModel<T>> {}',
      errors: [{ messageId: 'missing', data: { name: 'JobModel', self: 'JobModel<T>' } }],
    },
  ],
});
