import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-unhandled-pipe.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-unhandled-pipe', rule, {
  valid: [
    'await pipeline(createReadStream(path), parse(options), collect);',
    "await pipeToClose([await files.readStream(path)], await target.writeStream(path));",
    // orm-mysql, fs-onedrive: the source is a variable, and its errors are handled elsewhere
    'toServer.pipe(channel).pipe(fromServer);',
    'pass.pipe(local);',
  ],
  invalid: [
    { code: "createReadStream(path).pipe(parse(options)).on('error', reject).on('end', () => resolve(data));", errors: [{ messageId: 'pipe' }] },
    { code: '(await files.readStream(path)).pipe(res);', errors: [{ messageId: 'pipe' }] },
  ],
});
