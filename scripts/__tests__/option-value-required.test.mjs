import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/option-value-required.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const command = (option) => `@Command('migrate-create', 'x') ${option} export class MigrateCreateCommand extends CliCommand {}`;
const broken = (flags, option, fixed) => ({ code: command(option), output: command(fixed), errors: [{ messageId: 'optional', data: { flags } }] });

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('option-value-required', rule, {
  valid: [
    command("@Option('-o, --out <dir>', false, 'directory')"),
    command("@Option('--state <state...>', false, 'only these states; default every state')"),
    command("@Option('--json', false, 'print one JSON document')"),
    // meant to work without a value, and it says what that means
    command("@Option({ flags: '--level [level]', preset: '1' })"),
    command("@Argument('name', false, 'migration name [prefix]')"),
  ],
  invalid: [
    broken('-n, --name [name]', "@Option('-n, --name [name]', true, 'name prefix [a-z]')", "@Option('-n, --name <name>', true, 'name prefix [a-z]')"),
    broken('--state [state...]', "@Option('--state [state...]')", "@Option('--state <state...>')"),
    broken('--type [type]', "@Option({ flags: '--type [type]', choices: ['png', 'webp'] })", "@Option({ flags: '--type <type>', choices: ['png', 'webp'] })"),
  ],
});
