import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noHelperCopies } from '../no-helper-copies.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const className = [{ messageId: 'className' }];
const errorMessage = [{ messageId: 'errorMessage' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-helper-copies', noHelperCopies, {
  valid: [
    'getTypeName(value);',
    'errorMessage(error);',
    '`${this.constructor.name} failed`;',
    'scopes.map((scope) => scope.constructor.name);',
    // another fallback than String() gives another text
    'const text = error instanceof Error ? error.message : quote(error);',
    'const type = error instanceof Error ? error.constructor.name : typeof error;',
    "const decimal = typeof value.constructor === 'function' && typeof value.toFixed === 'function';",
    "const fields = typeof err.constructor === 'function' ? err.constructor[name] : undefined;",
  ],
  invalid: [
    { code: 'const text = error instanceof Error ? error.message : String(error);', errors: errorMessage },
    { code: 'throw new Failed(`no: ${e instanceof Error ? e.message : String(e)}`);', errors: errorMessage },
    { code: "const name = value.constructor?.name ?? 'object';", errors: className },
    { code: '(value as object | undefined)?.constructor?.name;', errors: className },
    { code: "const name = typeof v.constructor === 'function' ? v.constructor.name : String(v);", errors: className },
    {
      // packages/cache/src/codec.ts had this one
      code: `function className(proto: unknown): string {
        if (typeof proto === 'object' && proto !== null && 'constructor' in proto && typeof proto.constructor === 'function') return proto.constructor.name;
        return 'an unknown class';
      }`,
      errors: className,
    },
  ],
});
