import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-replaced-packages.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-replaced-packages', rule, {
  valid: ["import { randomUUID } from 'node:crypto';", "import { v5 as uuidv5 } from 'uuid';"],
  invalid: [
    { code: "import { v4 as uuidv4 } from 'uuid';", errors: [{ messageId: 'uuid' }] },
    { code: "import randomstring from 'randomstring';", errors: [{ messageId: 'randomstring' }] },
  ],
});
