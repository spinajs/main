import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/datetime-unreadable.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const model = (columns, imported = 'DateTime as DT') => `import { ${imported} } from '@spinajs/orm'; import { DateTime } from 'luxon'; export class AccessToken { ${columns} }`;
const errors = [{ messageId: 'unstated' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('datetime-unreadable', rule, {
  valid: [
    model("@DT({ nullable: true, unreadable: 'invalid' }) public RevokedAt?: DateTime<true>;"),
    model("@DT({ nullable: true, unreadable: 'null' }) public LastUsedAt?: DateTime<true>;"),
    // A column that is always set: a damaged value is no "never".
    model('@DT() public expires_at: DateTime;'),
    model('@DT() public expires_at!: DateTime;'),
    // They have no such option.
    model('@SoftDelete({ nullable: true }) public DeletedAt!: DateTime | null;'),
    // A decorator of the same name from elsewhere.
    "import { DateTime } from './columns.js'; class Report { @DateTime() public at?: Date; }",
  ],
  invalid: [
    { code: model('@DT() public RevokedAt?: DateTime<true>;'), errors },
    { code: model('@DateTimeColumn({ nullable: true }) public expires_at!: DateTime | null;', 'DateTime as DateTimeColumn'), errors },
    { code: model('@NullableDateTime() public revoked_at: DateTime | null;'), errors },
  ],
});
