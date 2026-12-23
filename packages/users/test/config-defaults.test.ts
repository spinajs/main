import 'mocha';
import { expect } from 'chai';

import usersConfig from '../src/config/users.js';
import { USERS_CONFIGURATION_SCHEMA, USERS_CREDENTIAL_ADMIN_CONFIGURATION_SCHEMA, USERS_EMAIL_DOMAINS_CONFIGURATION_SCHEMA } from '../src/index.js';
import { bootChild, disposeChildren, violationPaths } from './support/child-config.js';

const SCHEMAS = [USERS_CONFIGURATION_SCHEMA, USERS_EMAIL_DOMAINS_CONFIGURATION_SCHEMA, USERS_CREDENTIAL_ADMIN_CONFIGURATION_SCHEMA];

describe('users configuration schema', () => {
  afterEach(disposeChildren);

  it('gives an unconfigured app the values the shipped config file holds', async () => {
    const { config } = await bootChild({}, ...SCHEMAS);

    expect(config.get('users')).to.deep.equal(usersConfig.users);
    expect(config.get('authz.credentials')).to.deep.equal(usersConfig.authz.credentials);
  });

  it("keeps an application's own mail entry", async () => {
    const own = { enabled: true, template: './own.pug', subject: 'Own' };
    const { config } = await bootChild({ users: { email: { own } } }, ...SCHEMAS);

    expect(config.get('users.email.own')).to.deep.equal(own);
  });

  it('takes a profile provider with options', async () => {
    const { config } = await bootChild({ users: { user: { profile: { service: 'OwnProfileProvider', depth: 2 } } } }, ...SCHEMAS);

    expect(config.get('users.user.profile')).to.deep.equal({ service: 'OwnProfileProvider', depth: 2 });
  });

  describe('a bad value fails the boot with the full path of the bad key', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['an empty connection', { users: { email: { connection: '' } } }, 'users.email.connection'],
      ['an empty template', { users: { email: { banned: { template: '' } } } }, 'users.email.banned.template'],
      ['a template longer than 128 characters', { users: { email: { banned: { template: 't'.repeat(129) } } } }, 'users.email.banned.template'],
      ['a template given as { file, fs }', { users: { email: { banned: { template: { file: './a.pug', fs: 'fs-templates' } } } } }, 'users.email.banned.template'],
      ['an empty subject', { users: { email: { created: { subject: '' } } } }, 'users.email.created.subject'],
      ['a subject longer than 128 characters', { users: { email: { created: { subject: 's'.repeat(129) } } } }, 'users.email.created.subject'],
      ['a mail switch that is not a boolean', { users: { email: { created: { enabled: 'yes' } } } }, 'users.email.created.enabled'],
      ['a registration switch that is not a boolean', { users: { registration: { enabled: 'yes' } } }, 'users.registration.enabled'],
      ['an empty profile provider', { users: { user: { profile: '' } } }, 'users.user.profile'],
    ];

    for (const [label, values, path] of cases) {
      it(`for ${label}`, async () => {
        expect(await violationPaths(values, ...SCHEMAS)).to.include(path);
      });
    }
  });
});
