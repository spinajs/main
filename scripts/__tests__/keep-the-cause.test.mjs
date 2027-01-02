import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/keep-the-cause.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const lost = (name) => [{ messageId: 'lost', data: { name } }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('keep-the-cause', rule, {
  valid: [
    "try { connect(); } catch (e) { throw new IOFail('Cannot connect to ftp server', e); }",
    'try { connect(); } catch (e) { throw new IOFail(`Cannot connect: ${errorMessage(e)}`, e); }',
    "try { copy(); } catch (e) { throw new AuthzAdminFailure('invalid_query', `not plain data: ${describeError(e)}`, undefined, { cause: e }); }",
    // one known error turned into another for the caller
    'try { await work(); } catch (err) { if (err instanceof ActionRefused) { throw new Forbidden(err.message); } throw err; }',
    // the text was cleaned of secrets, and the error may hold them
    'try { send(); } catch (err) { throw new IOFail(`not sent: ${errorMessage(redactError(err, secrets))}`); }',
    // preserve-caught-error reports the built-in classes
    'try { connect(); } catch (e) { throw new Error(e.message); }',
    // another `e` than the caught one
    'try { connect(); } catch (e) { return () => { throw new IOFail(e.message); }; }',
    'try { connect(); } catch (e) { throw new IOFail(`Cannot connect: ${state.e.message}`); }',
  ],
  invalid: [
    { code: 'try { connect(); } catch (e) { this.FtpClient.close(); throw new IOFail(`Cannot connect to ftp server: ${errorMessage(e)}`); }', errors: lost('e') },
    { code: 'try { compile(); } catch (err) { throw new InvalidOption(`the rule does not compile: ${(err as Error).message}`); }', errors: lost('err') },
    { code: 'try { check(); } catch (e) { if (!(e instanceof TypeError)) throw e; throw new InvalidConfiguration(`not copied (${e.message})`); }', errors: lost('e') },
  ],
});
