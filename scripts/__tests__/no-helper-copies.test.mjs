import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noHelperCopies } from '../no-helper-copies.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errorMessage = [{ messageId: 'errorMessage' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-helper-copies', noHelperCopies, {
  valid: [
    'errorMessage(error);',
    // another fallback than String() gives another text
    'const text = error instanceof Error ? error.message : quote(error);',
    'const type = error instanceof Error ? error.constructor.name : typeof error;',
  ],
  invalid: [
    { code: 'const text = error instanceof Error ? error.message : String(error);', errors: errorMessage },
    { code: 'throw new Failed(`no: ${e instanceof Error ? e.message : String(e)}`);', errors: errorMessage },
  ],
});
