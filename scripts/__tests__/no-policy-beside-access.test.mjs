import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-policy-beside-access.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-policy-beside-access', rule, {
  valid: [
    "class A { @Post(':id/send') @Access('payout:send', { also: [OfficeHoursOnly] }) send() {} }",
    // at two places the groups add up
    "@Policy(OfficeHoursOnly) class A { @Get() @Access('payout:read') list() {} }",
    // AuthnMfaEnrolmentController: two policies, one of them enough, on purpose
    "class A { @Post('mfa') @Policy(PendingMfaEnrolment) @Policy([Authenticated, NoTokenAuthPolicy]) begin() {} }",
  ],
  invalid: [
    { code: "class A { @Post(':id/send') @Access('payout:send') @Policy(OfficeHoursOnly) send() {} }", errors: [{ messageId: 'alternative', data: { access: 'Access', policy: 'Policy' } }] },
    { code: "@SocketPolicy(OfficeHoursOnly) @SocketAccess('chat:write') class A {}", errors: [{ messageId: 'alternative', data: { access: 'SocketAccess', policy: 'SocketPolicy' } }] },
  ],
});
