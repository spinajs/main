import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-caught-reply.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-caught-reply', rule, {
  valid: [
    '@OnError(ActionRefused, hookRefusalResponse) class A extends BaseController { @Post() async a() { return new Ok(await this.Tokens.create()); } }',
    // cleans up and lets the error through
    'class A extends BaseController { @Put() async put(body) { try { return await this.write(body); } catch (err) { body.destroy(); throw err; } } }',
    // the work is done, only a later part of it failed
    "class A extends BaseController { @Post() async add() { try { return await this.create(); } catch (err) { if (!(err instanceof UserCreatedIncomplete)) throw err; return new Ok({ Incomplete: true }); } } }",
    // a helper that gives no reply
    'class A extends BaseController { private parse(text) { try { return JSON.parse(text); } catch { return undefined; } } }',
    'class A extends BaseController { @Post() async a() { try { await this.run(); } catch (err) { this.Log.warn(err); } return new AcceptedResponse(); } }',
    'class TokenService { async create() { try { return await this.write(); } catch (err) { throw new TokenRefused(err); } } }',
  ],
  invalid: [
    { code: "class A extends BaseController { @Post('tokens') async create() { try { await this.Tokens.create(); } catch (err) { return refusedByHook(err, 'authn.token.create'); } } }", errors: [{ messageId: 'mapped' }] },
    { code: "class A { @Get() async explain() { try { await this.Replay.replay(); } catch (e) { if (e instanceof Busy) return new TooManyRequests({ error: 'replay_busy' }); throw e; } } }", errors: [{ messageId: 'mapped' }] },
    { code: 'class A extends BaseController { async once(work) { try { return await work(); } catch (err) { throw new ResourceDuplicated(err.message); } } }', errors: [{ messageId: 'mapped' }] },
  ],
});
