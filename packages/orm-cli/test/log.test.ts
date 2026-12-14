import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'cli');

// What the spinajs bin does in an app that imports nothing: it imports the command files of system.dirs.cli, and
// nothing else. This process already loaded @spinajs/log, so the check runs in its own. It runs against the built lib/.
const LOG_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
console.log(typeof DI.resolve(Log, ['ORM']).trace);
`;

describe('orm-cli logging without the app imported', function () {
  this.timeout(30000);

  for (const file of readdirSync(CLI_DIR).filter((f) => f.endsWith('.js'))) {
    it(`${file} registers the Log the commands and the ORM log through`, () => {
      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', LOG_AFTER_IMPORT, join(CLI_DIR, file)], { cwd: join(CLI_DIR, '..', '..'), encoding: 'utf8' });
      expect(stdout.trim().split('\n').at(-1)).to.equal('function');
    });
  }
});
