import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/parser-refuses-bad-value.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const command = (decorator, body = '') => `@Command('rbac:user-ban', 'x') ${decorator} export class BanUser extends CliCommand { ${body} }`;
const accepts = (decorator, result) => ({ code: command(decorator), errors: [{ messageId: 'accepts', data: { result } }] });

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('parser-refuses-bad-value', rule, {
  valid: [
    command("@Option('-k, --bound <k>', false, 'objects per type', 3, parseBound)"),
    command("@Argument('duration', false, 'minutes', 24 * 60)"),
    // commander refuses every other text before the parser runs
    command("@Option({ flags: '--level <n>', choices: ['1', '2', '3'], parser: (v) => parseInt(v, 10) })"),
    command('', 'async execute(options) { return options.dryRun === true; }'),
    command('', 'async execute() { return Number(row.count); }'),
    'class Reader { read(options) { return Number(options.size); } }',
  ],
  invalid: [
    accepts("@Option('--schedule-delay <delay>', false, 'delay', undefined, Number)", 'NaN'),
    accepts("@Argument('duration', false, 'minutes', 24 * 60, (opt: string) => parseInt(opt))", 'NaN or a part of it'),
    accepts("@Option({ flags: '--limit <n>', parser: (v) => Number.parseInt(v, 10) })", 'NaN or a part of it'),
    accepts("@Argument('active', true, 'true / false', false, (opt: string) => (opt.toLowerCase() === 'true' ? true : false))", 'false'),
    accepts("@Argument('active', true, 'true / false', false, (v) => v === 'true')", 'false'),
    { code: command("@Option('--width <width>')", 'private viewport(options) { return parseInt(options.width, 10); }'), errors: [{ messageId: 'late', data: { option: 'options.width' } }] },
  ],
});
