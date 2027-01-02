import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-unread-injection.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const unread = (name) => [{ messageId: 'unread', data: { name } }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-unread-injection', rule, {
  valid: [
    'class A { @Autoinject(Clock) protected Clock: Clock; now() { return this.Clock.now(); } }',
    'class A { @Logger("a") protected Log: Log; run() { const { Log } = this; Log.info("x"); } }',
    // starts the Orm before the first query
    'class A { @Autoinject(Orm) protected Orm: Orm; }',
    // read in other files
    'class A { @Autoinject(Clock) public Clock: Clock; }',
    'abstract class A { @Autoinject(Clock) protected Clock: Clock; }',
    'class A extends B { @Config("a.ttl") protected override Ttl: number; }',
    'class A extends RedisConnection { @Config("a.redis") protected Options: RedisOptions; }',
    'class A { protected count = 0; }',
  ],
  invalid: [
    {
      code: 'class DbAuthnThrottle extends AuthnThrottle { @Autoinject(Configuration) protected Configuration: Configuration; @Config("authn.throttle") protected Params: ThrottleParams; limit() { return this.Params; } }',
      errors: unread('Configuration'),
    },
    { code: 'class A { @Config("a.ttl") private Ttl: number; }', errors: unread('Ttl') },
    { code: 'class A { @LazyInject(Clock) protected Clock: Clock; }', errors: unread('Clock') },
  ],
});
