import { expect } from 'chai';
import { analyzePackage } from '../../src/analyze-package.js';

describe('end to end: the @spinajs/tenancy-orm fragment', function () {
  this.timeout(300000);

  it('lists the four teams models it registers as tenant models, and warns no TEN016', async () => {
    const fragment = await analyzePackage({ tsconfig: '../tenancy-orm/tsconfig.build.json', packageRoot: '../tenancy-orm' });
    expect(fragment.tenancy?.models.map((m) => m.model)).to.include.members(['@spinajs/teams:Team', '@spinajs/teams:Group', '@spinajs/teams:TeamInvitation', '@spinajs/teams:TeamInvitationUse']);
    expect(fragment.diagnostics.filter((d) => d.code === 'TEN016')).to.deep.equal([]);
  });
});
