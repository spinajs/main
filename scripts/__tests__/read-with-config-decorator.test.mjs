import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/read-with-config-decorator.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const inClass = (property, read) => `class Registry { ${property} report() { return ${read}; } }`;
const error = (path) => [{ messageId: 'read', data: { path } }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('read-with-config-decorator', rule, {
  valid: [
    "class Registry { @Config('http.socket.access.default') protected Access: string; report() { return this.Access; } }",
    inClass('@Autoinject() protected Configuration: Configuration;', 'this.Configuration.get(options.path)'),
    inClass('@Autoinject(Configuration) protected Config?: Configuration;', "this.Config?.get('tenancy.orm')"),
    // A source uses the configuration it is given.
    inClass('protected Configuration!: Configuration;', "this.Configuration.get('db.Connections')"),
    inClass('@Autoinject() protected Cache: Cache;', "this.Cache.get('key')"),
    "class Jobs { @Schedule('sweep', { every: () => cfg('upload.sweeper.every') }) sweep() {} static path() { return cfg('fs.temp'); } }",
    "export const every = cfg('upload.sweeper.every');",
  ],
  invalid: [
    { code: inClass('@Autoinject(Configuration) protected Cfg: Configuration;', "this.Cfg.get<string>('http.socket.access.default')"), errors: error("'http.socket.access.default'") },
    { code: inClass('@Autoinject() protected Configuration: Configuration;', "this.Configuration.get(['db', 'Aliases'])"), errors: error("['db', 'Aliases']") },
    { code: inClass('', "cfg<boolean>('users.registration.activate')"), errors: error("'users.registration.activate'") },
  ],
});
