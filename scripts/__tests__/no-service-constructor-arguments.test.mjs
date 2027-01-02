import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-service-constructor-arguments.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-service-constructor-arguments', rule, {
  valid: [
    '@Injectable(MfaEnrolments) class A { @Autoinject(DbMfaStore) protected Store: DbMfaStore; constructor() { super(); } }',
    // resolved with arguments
    '@NewInstance() @Injectable() class A { constructor(readonly maxAge: number) {} }',
    '@PerInstanceCheck() @Injectable() class A { constructor(readonly bucket: string) {} }',
    // the container passes what @Inject names
    '@Injectable() @Inject(Clock) class A { constructor(readonly clock: Clock) {} }',
    // the http package passes the error
    '@HandleException(NotFound) @Injectable(Response) class A { constructor(error: NotFound) {} }',
    // no service
    'class A { constructor(readonly name: string) {} }',
    // no contract: its owner resolves it with options, in a container of its own
    '@PerChildInstance() export class OrmMigrationGuard { constructor(protected Options: IOrmMigrationGuardOptions = {}) {} }',
  ],
  invalid: [
    { code: '@PerChildInstance() @Injectable(AuthnThrottle) class DbAuthnThrottle { constructor(private readonly fixedParams?: ThrottleParams) { super(); } }', errors: [{ messageId: 'argument' }] },
    { code: '@Singleton() class A { constructor(options = {}) {} }', errors: [{ messageId: 'argument' }] },
  ],
});
