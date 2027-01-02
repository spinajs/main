import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/error-as-object.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const filename = 'packages/email-verification/src/service.ts';
const bad = (statement) => ({ code: `try { run(); } catch (err) { ${statement} }`, filename, errors: [{ messageId: 'object' }] });
const good = (statement) => ({ code: `try { run(); } catch (err) { ${statement} }`, filename });

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('error-as-object', rule, {
  valid: [
    good("this.Log.warn(err as Error, 'Verifier failed');"),
    good("this.Log.warn({ domain, error: err }, 'Verifier failed for ${domain}');"),
    // the whole error is there as well
    good("this.Log.warn({ error: err, reason: err.message }, 'Verifier failed: ${reason}');"),
    good("this.Log.warn({ errorClass: errorClassOf(err) }, 'Verifier failed (${errorClass})');"),
    good('throw new Exception(err.message);'),
    "this.Log.info({ text: mail.message }, 'sent');",
  ],
  invalid: [
    bad("this.Log.warn({ domain, error: (err as Error).message }, 'Verifier failed for ${domain}: ${error}');"),
    bad("this.Log.warn({ error: err instanceof Error ? err.message : String(err) }, 'DNS lookup failed: ${error}');"),
    bad("this.Log.warn({ err }, 'Verifier failed');"),
    bad('this.Log.warn(`${err.message}; skipped`);'),
    bad('this.init.log.warn(`write failed: ${err}`);'),
    bad("this.Log.warn('write failed: %s', (err as Error).message);"),
    bad("this.Log.warnOnce('write', 'write failed: ' + err);"),
    { code: 'this.Log.debug(`run failed${ error ? ` (${error.message})` : "" }; retrying`);', filename, errors: [{ messageId: 'object' }] },
    { code: "try { run(); } catch (e) { this.Log.warn({ reason: e.message }, 'failed: ${reason}'); }", filename, errors: [{ messageId: 'object' }] },
    {
      code: 'this.d.log?.warn(`back-channel logout for ${provider}: ${err instanceof Error ? err.message : String(err)}`);',
      filename: 'packages/authn-oidc/src/token/logout-token.ts',
      errors: [{ messageId: 'classOnly' }],
    },
  ],
});
