import 'mocha';
import { expect } from 'chai';
import { DataValidator, ValidationFailed } from '@spinajs/validation';
import type { ErrorContext } from '@spinajs/http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { byField, failedInput } from '../../src/validation/answers.js';

const BODY = {
  $id: 'authn.AnswersTestBody',
  type: 'object',
  required: ['login', 'password', 'confirmPassword'],
  properties: { login: { type: 'string' }, password: { type: 'string', minLength: 8 }, confirmPassword: { type: 'string' } },
  additionalProperties: false,
};

describe('validation answers over a real DataValidator', function () {
  this.timeout(15000);

  let app: TestApp;
  let validator: DataValidator;

  before(async () => {
    app = await createTestApp({ scope: 'child', bootstrap: false, config: { validation: { allErrors: true, removeAdditional: false, useDefaults: true, coerceTypes: true, messages: false } } });
    validator = await app.resolve(DataValidator);
  });

  after(() => app?.dispose());

  const refusal = (body: object): ValidationFailed => {
    try {
      validator.validate(BODY, body);
    } catch (err) {
      if (err instanceof ValidationFailed) return err;
      throw err;
    }
    throw new Error('the body passed');
  };

  it('failedInput gets every missing and every unknown field', () => {
    const input = failedInput(refusal({ x: 1, y: 2 }));

    expect(input.schema).to.eq('authn.AnswersTestBody');
    expect(input.fields).to.deep.eq(['login', 'password', 'confirmPassword']);
    expect(input.unknown).to.deep.eq(['x', 'y']);
  });

  it('byField answers for the first failed field in its own order', async () => {
    const answer = byField(
      { password: () => 'password' as never, confirmPassword: () => 'confirmPassword' as never },
      () => 'otherwise' as never,
    );
    const ctx = {} as ErrorContext;

    for (const [body, expected] of [
      [{ login: 'a' }, 'password'],
      [{ login: 'a', password: 'long enough' }, 'confirmPassword'],
      [{ login: 'a', password: 'long enough', confirmPassword: 'x', extra: 1 }, 'otherwise'],
    ] as const) {
      const err = refusal(body);
      expect(await answer(failedInput(err), err, ctx), JSON.stringify(body)).to.eq(expected);
    }
  });
});
