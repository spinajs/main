import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/wait-for-close.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('wait-for-close', rule, {
  valid: [
    'await pipeToClose([body], await this.TempFs.writeStream(local));',
    "const out = await files.writeStream(path, source); await once(out, 'close');",
    'await pipeline(body, createGzip(), res);',
    "res.once('finish', () => end());",
    // fs-onedrive: finished() waits for the 'close' of a local file, and rejects when the stream is destroyed early
    'const local = await this.TempFs.writeStream(staged); await finished(local);',
  ],
  invalid: [
    { code: 'await pipeline(body, await this.TempFs.writeStream(local));', errors: [{ messageId: 'close' }] },
    { code: 'const target = await files.writeStream(path); await pipeline(source, target);', errors: [{ messageId: 'close' }] },
    { code: "const out = await files.writeStream(path); source.pipe(out); out.on('finish', resolve);", errors: [{ messageId: 'close' }] },
  ],
});
