import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-raw-request.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-raw-request', rule, {
  valid: ["class A extends BaseController { @Get(':id') async one(@CurrentPrincipal() caller: Principal, @Param() id: string) {} }", 'class AreaPolicy extends BasePolicy { execute(@Req() req: Request) {} }'],
  invalid: [
    { code: "class JobsController extends BaseController { @Get(':jobId/status') async getStatus(@Param() jobId: string, @Req() req: Request) {} }", errors: [{ messageId: 'rawRequestArg' }] },
    { code: "class SchedulesController extends BaseController { @Get(':name/events') async events(@Param() name: string, @Res() res: ServerResponse) {} }", errors: [{ messageId: 'rawRequestArg' }] },
  ],
});
