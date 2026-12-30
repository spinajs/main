import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';

describe('permissions of @Access and @SocketAccess given as constants', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyzePackage({ tsconfig: 'test/fixtures/authz-pkg/tsconfig.json', packageRoot: 'test/fixtures/authz-pkg' });
  });

  const route = (handler: string) => fragment.controllers.find((c) => c.className === 'PermissionConstantsController')!.routes.find((r) => r.handler === handler)!;
  const command = (name: string) => fragment.socketControllers.find((c) => c.className === 'PermissionConstantsSocket')!.commands.find((c) => c.name === name)!;
  const entry = (id: string) => fragment.authz?.entryPoints.find((e) => e.id === id)?.access;

  it('are read from a member of a constant object, its own or of another package', () => {
    expect(route('member').access).to.deep.equal(['notes:read']);
    expect(route('imported').access).to.deep.equal(['scheduler:read']);
    expect(command('member').access).to.deep.equal(['notes:read']);
  });

  it('are read in a list and through a spread', () => {
    expect(route('list').access).to.deep.equal(['scheduler:read', 'notes:read']);
    expect(route('spread').access).to.deep.equal(['notes:read', 'notes:edit']);
    expect(command('list').access).to.deep.equal(['scheduler:read', 'notes:read']);
  });

  it('keep the rule with no permissions when one of them cannot be read', () => {
    expect([route('unread'), route('partly'), command('unread'), command('partly')].map((x) => x.access)).to.deep.equal([[], [], [], []]);
    expect(route('partly').middlewares).to.deep.equal([]);
    expect(entry('GET /permissions/unread')).to.deep.equal([[{ type: 'AccessPolicy', options: [] }]]);
    expect(entry('permissions.partly')).to.deep.equal([[{ type: 'SocketAccessPolicy', options: [] }]]);
    const notes = fragment.diagnostics.filter((d) => d.code === 'CMP001' && d.source?.file === 'src/access-constants.ts').map((d) => d.message);
    expect(notes).to.deep.equal(Array(4).fill('non-literal decorator argument: permissionOf()'));
  });

  it('are in the fragment of scheduler-http for every route', async function () {
    this.timeout(300000);
    const { controllers } = await analyzePackage({ tsconfig: '../scheduler-http/tsconfig.build.json', packageRoot: '../scheduler-http' });
    const names = new Set(controllers.flatMap((c) => c.routes.flatMap((r) => r.access ?? ['none'])));
    expect([...names].sort()).to.deep.equal(['scheduler:manage', 'scheduler:read', 'scheduler:run']);
  });
});
