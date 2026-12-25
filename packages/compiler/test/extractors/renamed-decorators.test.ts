import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';

describe('guards, @Hidden and @Schema by the package that declares them', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/renamed-decorators/tsconfig.json', packageRoot: 'test/fixtures/renamed-decorators' });
  });

  const route = (handler: string) => fragment.controllers.flatMap((c) => c.routes).find((r) => r.handler === handler)!;
  const access = (id: string) => fragment.authz?.entryPoints.find((e) => e.id === id)?.access;
  const properties = (className: string) => (fragment.schemas[`spinajs/renamed-decorators/${className}`] as { properties: object }).properties;
  const owner = { type: 'OwnerPolicy', options: [] };

  describe('under an import alias', () => {
    it('leaves a @Hidden column out of the schema', () => {
      expect(properties('Account')).to.deep.equal({ Id: { type: 'number' } });
    });

    it('publishes the explicit @Schema', () => {
      expect(properties('AccountFilter')).to.deep.equal({ Name: { type: 'string', maxLength: 5 } });
    });

    it('records @Access with its options, @AllowAnonymous and @Policy', () => {
      expect(route('guarded')).to.deep.include({ access: ['account:read'], middlewares: [{ type: 'AuthzFieldsMiddleware', options: [] }] });
      expect(access('GET /renamed/guarded/:id')).to.deep.equal([[{ type: 'AccessPolicy', options: ['account:read', { resource: { type: 'account' } }] }]]);
      expect(route('open')).to.deep.include({ access: ['account:read'], allowAnonymous: true });
      expect(route('policy').policies).to.deep.equal([[owner]]);
    });

    it('keeps an abstract base whose only decorator is a guard', () => {
      expect(fragment.controllerBases?.find((c) => c.className === 'GuardedBase')?.access).to.deep.equal(['account:read']);
    });

    it('records @SocketAccess with its options and @SocketPolicy', () => {
      expect(access('renamed.guarded')).to.deep.equal([[owner, { type: 'SocketAccessPolicy', options: ['account:read', { allowAnonymous: true }] }]]);
      expect(fragment.socketControllers.find((c) => c.className === 'RenamedSocket')?.commands[0].fields).to.equal('filter');
    });
  });

  describe("an application's own decorator of the same name", () => {
    it('still leaves the column of an own @Hidden out: it may wrap the framework decorator', () => {
      expect(properties('Label')).to.deep.equal({ Id: { type: 'number' } });
    });

    it('still publishes the explicit schema passed to an own wrapper of @Schema', () => {
      expect(properties('LabelFilter')).to.deep.equal({ Text: { type: 'string', maxLength: 5 } });
    });

    it('guards no route, socket command or base controller', () => {
      expect(route('label')).to.deep.include({ policies: [], middlewares: [] }).and.not.have.property('access');
      expect(access('own.label')).to.deep.equal([]);
      expect(fragment.controllerBases?.some((c) => c.className === 'OwnBase') ?? false).to.equal(false);
      expect(fragment.diagnostics.filter((d) => d.code === 'AUTHZ013')).to.deep.equal([]);
    });

    it('still records an own @AllowAnonymous: a route may not be shown more closed than it is', () => {
      const open = [[{ type: 'AccessPolicy', options: ['label:read', { allowAnonymous: true }] }]];
      expect(route('filter')).to.have.property('allowAnonymous', true);
      expect(access('GET /own-alias/aliased')).to.deep.equal(open);
      expect(access('GET /own-wrapper/wrapped')).to.deep.equal(open);
      expect(fragment.controllerBases?.find((c) => c.className === 'OwnAnonymousBase')).to.have.property('allowAnonymous', true);
      expect(access('GET /own-wrapper/inherited')).to.deep.equal(open);
    });
  });
});
