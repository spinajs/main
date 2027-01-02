import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-node-fs.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-node-fs', rule, {
  valid: [
    "import { FileSystem, getFs } from '@spinajs/fs';",
    "import type { Stats } from 'node:fs';",
    "import { type Stats } from 'fs';",
    "import { homedir } from 'node:os';",
  ],
  invalid: [
    { code: "import { rm } from 'node:fs/promises';", errors: [{ messageId: 'fs' }] },
    { code: "import * as fs from 'fs';", errors: [{ messageId: 'fs' }] },
    { code: "import { type Stats, createReadStream } from 'fs';", errors: [{ messageId: 'fs' }] },
    { code: "const { readFile } = await import('node:fs/promises');", errors: [{ messageId: 'fs' }] },
    { code: "import { tmpdir } from 'os';", errors: [{ messageId: 'tmpdir' }] },
  ],
});
