import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-request-value-function.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-request-value-function', rule, {
  valid: [
    "class A { @Get('a') async list(@ActiveSession() session: Session) { const rows = await this.Keys.list(session.identity); } }",
    // loads data, takes nothing apart
    "class A { @Get('a') async get(@Param() id: string) { const row = await rowFor('read', () => query(id)); } }",
    'class A { @Get() async a(@Query() q: Filter) { const now = clock(); } }',
    // Telemetry.ts: a global gives no value of the request
    'class A { @Get() timeline(@Query() buckets?: string) { const count = Number(buckets); } }',
    // Security.ts: loads the record the route names
    "class A { @Post(':user') async activate(@CurrentPrincipal() caller: Principal, @Param() user: string) { const target = await lifecycleTarget(caller, 'users:update', user); } }",
    // AuthnLoginController.ts: does work
    'class A { @Del() async logout(@AuthnSession() session: Session) { const redirect = await runLogoutExtensions(this.Container, session, this.Log); } }',
    // the operation gives the answer
    'class A { @Get() async one(@CurrentPrincipal() caller: Principal, @Param() id: string) { const row = await this.Rows.byId(id); if (row.Owner !== caller.id) throw new ResourceNotFound(); } }',
    'class A { @Get() async page(@Header("accept") accept: string) { if (!this.Enabled || !accept) return new NotFound(); if (accept === "a") return new Ok(); } }',
    // no action
    'class A { run(client: Client) { const session = activeSessionOf(client); } }',
  ],
  invalid: [
    { code: 'class A { @Get() async a(@ClientContext() client: Client) { const session = activeSessionOf(client); } }', errors: [{ messageId: 'value', data: { name: 'activeSessionOf' } }] },
    { code: "class A { @Post('a') async a(@Body() body: Login, @ClientContext() client: Client) { const fresh = await freshAuthOrAnswer(this.Container, client, body.password); } }", errors: [{ messageId: 'value', data: { name: 'freshAuthOrAnswer' } }] },
    // the same value, handed on at once
    { code: 'class A { @Get() async a(@Req() req: Request, @CurrentUser() user: User) { return new Ok(await this.Metadata.list(ownMetadata(req, user))); } }', errors: [{ messageId: 'value', data: { name: 'ownMetadata' } }] },
    { code: "class A { @Del() async a(@ClientContext() client: Client) { await this.Hooks.run('authn.logout', { ctx: contextOf(client, 'request') }); } }", errors: [{ messageId: 'value', data: { name: 'contextOf' } }] },
    { code: "class A { @Del(':subject') async a(@Param() subject: string) { await this.Teams.remove(parseSubjectLabel(subject)); } }", errors: [{ messageId: 'value', data: { name: 'parseSubjectLabel' } }] },
    // the same check, written out
    { code: "class A { @Post() async a(@ClientContext() client: Client) { const session = client.session; if (!session) throw unauthenticated('this route needs a session'); } }", errors: [{ messageId: 'guard' }] },
    { code: "class A { @Get() a(@Query() parentId?: string, @Query() root?: boolean) { if (root && parentId !== undefined) { return new BadRequestResponse('not both'); } } }", errors: [{ messageId: 'guard' }] },
  ],
});
