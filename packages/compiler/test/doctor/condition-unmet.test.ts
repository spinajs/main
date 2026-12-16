import 'mocha';
import { expect } from 'chai';
import { conditionUnmet } from '../../src/doctor/rules/condition-unmet.js';
import { fixture, service, controller, src } from './fixture.js';

describe('CFG003 condition-unmet', () => {
  const base = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
  const later = { code: 'CFG003', severity: 'warning', message: 'Later registers conditionally (after a return in bootstrap()); the manifest cannot tell whether it loads', source: src('src/later.ts', 8, 'fixture-app') };
  const plugin = { code: 'CFG003', severity: 'warning', message: 'Plugin registers conditionally (inside ForOfStatement); the manifest cannot tell whether it loads', source: src('src/plugin.ts', 3, '@acme/plugins') };
  const m = fixture({
    services: [
      service({ className: 'OidcProvider', condition: { kind: 'config', path: 'authn.oidc.enabled' }, source: src('src/oidc.ts', 2) }),
      service({ className: 'SqsTransport', condition: { kind: 'config', path: 'queue.default', expected: 'sqs' } }),
      service({ className: 'Later', condition: { kind: 'dynamic', reason: 'after a return in bootstrap()' }, source: src('src/later.ts', 8, 'fixture-app') }),
      service({ className: 'Plugin', condition: { kind: 'dynamic', reason: 'inside ForOfStatement' }, source: src('src/plugin.ts', 3, '@acme/plugins') }),
    ],
    values: [
      { token: '__x__', kind: 'value', source: src('src/x.ts'), condition: { kind: 'config', path: 'x.on' } },
      { token: '__configurationSchema__', kind: 'value', source: src('src/schemas.ts', 13, '@spinajs/configuration'), condition: { kind: 'dynamic', reason: 'inside FunctionDeclaration' } },
    ],
    controllers: [controller({ className: 'AdminController', condition: { kind: 'config', path: 'admin.enabled' } })],
  });

  it('without config: only dynamic conditions are reported', () => {
    expect(conditionUnmet.run(m, base)).to.deep.equal([later]);
  });

  it('a dynamic condition of a dependency is reported only when spinajs.doctor.ownPackages lists the package', () => {
    expect(conditionUnmet.run(m, { ...base, ownPackages: ['@acme/*'] })).to.deep.equal([later, plugin]);
  });

  it('with config: unmet config conditions are listed as info', () => {
    const ctx = { ...base, config: { authn: { oidc: { enabled: false } }, queue: { default: 'amqp' }, x: { on: true }, admin: { enabled: true } } };
    expect(conditionUnmet.run(m, ctx)).to.deep.equal([
      { code: 'CFG003', severity: 'info', message: "OidcProvider will not register: config 'authn.oidc.enabled' is falsy", source: src('src/oidc.ts', 2) },
      { code: 'CFG003', severity: 'info', message: 'SqsTransport will not register: config \'queue.default\' is not "sqs"', source: src('src/SqsTransport.ts') },
      later,
    ]);
  });
});
