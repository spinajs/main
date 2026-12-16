import 'mocha';
import { expect } from 'chai';
import type { ManifestFragment, PersonalDataEntry } from '@spinajs/manifest';
import { analyzePackage } from '../../src/index.js';
import { createContext } from '../../src/context.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { personalDataOf, PRIVACY } from '../../src/extractors/personal-data.js';

const analyze = (name: string): Promise<ManifestFragment> => analyzePackage({ tsconfig: `test/fixtures/${name}/tsconfig.json`, packageRoot: `test/fixtures/${name}` });

const withoutSource = ({ source, ...rest }: PersonalDataEntry): Omit<PersonalDataEntry, 'source'> & { line: number } => ({ ...rest, line: source.line });

describe('personal data', () => {
  let fragment: ManifestFragment;
  before(async () => {
    fragment = await analyze('privacy-pkg');
  });

  it('records the three entries of @DataSubject, @PersonalData and @PersonalData.Model with their literal options', () => {
    const rows = fragment.personalData?.filter((r) => r.model === 'privacy-pkg:User' || r.model === 'privacy-pkg:Newsletter').map(withoutSource);
    expect(rows).to.deep.equal([
      { model: 'privacy-pkg:User', subject: true, subjectType: 'customer', line: 9 },
      { model: 'privacy-pkg:User', column: 'Email', category: 'contact', erasedValue: 'unique', retention: '2y', line: 13 },
      { model: 'privacy-pkg:User', column: 'Phone', erasedValue: 'constant', purpose: 'support', line: 14 },
      { model: 'privacy-pkg:Newsletter', erase: 'delete', retention: '90d', line: 17 },
    ]);
  });

  it('leaves out an option it cannot read and notes it as CMP001', () => {
    const phone = fragment.personalData?.find((r) => r.column === 'Phone');
    expect(phone).to.not.have.property('category');
    expect(fragment.diagnostics.some((d) => d.code === 'CMP001' && d.message.includes('categoryOf()') && d.source?.line === 14)).to.equal(true);
  });

  it('ignores decorators of the same name that @spinajs/privacy does not declare', () => {
    expect(fragment.personalData?.some((r) => r.model === 'privacy-pkg:Robot')).to.equal(false);
  });

  it('inherits from a local base and from a dependency fragment, the nearest declaration of a column winning', () => {
    const of = (model: string): unknown[] | undefined => fragment.personalData?.filter((r) => r.model === model).map(withoutSource);
    expect(of('privacy-pkg:Invoice')).to.deep.equal([
      { model: 'privacy-pkg:Invoice', purpose: 'billing', line: 30 },
      { model: 'privacy-pkg:Invoice', column: 'Iban', category: 'financial', retention: '10y', line: 38 },
    ]);
    expect(of('privacy-pkg:Lead')).to.deep.equal([
      { model: 'privacy-pkg:Lead', purpose: 'marketing', line: 41 },
      { model: 'privacy-pkg:Lead', column: 'Phone', category: 'contact', line: 69 },
      { model: 'privacy-pkg:Lead', column: 'Email', category: 'identity', line: 70 },
    ]);
  });

  it('does not make a subclass of a data subject a data subject', () => {
    expect(fragment.personalData?.filter((r) => r.model === 'privacy-pkg:Admin').map((r) => r.column ?? null)).to.deep.equal(['Email', 'Phone']);
  });

  it('keeps the last declaration of a key, as the registry does at run time', () => {
    expect(fragment.personalData?.filter((r) => r.model === 'privacy-pkg:Member').map(withoutSource)).to.deep.equal([
      { model: 'privacy-pkg:Member', column: 'Email', category: 'identity', line: 68 },
    ]);
  });

  it('records literal registerPersonalData and registerDataSubject calls, also for a model of another package, sorted by source', () => {
    expect(fragment.personalData?.map((r) => [r.model, r.column ?? null, r.source.line])).to.deep.equal([
      ['privacy-pkg:CastAs', null, 26],
      ['privacy-pkg:CastParen', null, 27],
      ['privacy-pkg:CastSatisfies', 'Email', 28],
      ['privacy-pkg:CastNonNull', 'Email', 29],
      ['privacy-pkg:User', null, 9],
      ['privacy-pkg:User', 'Email', 13],
      ['privacy-pkg:Admin', 'Email', 13],
      ['privacy-pkg:User', 'Phone', 14],
      ['privacy-pkg:Admin', 'Phone', 14],
      ['privacy-pkg:Newsletter', null, 17],
      ['privacy-pkg:Invoice', null, 30],
      ['privacy-pkg:Invoice', 'Iban', 38],
      ['privacy-pkg:Lead', null, 41],
      ['privacy-pkg:Order', 'DeliveryAddress', 55],
      ['@spinajs/queue:JobModel', null, 56],
      ['@spinajs/queue:JobModel', 'Owner', 57],
      ['privacy-pkg:Member', 'Email', 68],
      ['privacy-pkg:Lead', 'Phone', 69],
      ['crm-lib:Contact', 'Phone', 69],
      ['privacy-pkg:Lead', 'Email', 70],
      ['crm-lib:Contact', 'Email', 70],
    ]);
    expect(fragment.personalData?.find((r) => r.model === 'privacy-pkg:Order')).to.include({ category: 'address', erasedValue: 'constant', retentionFrom: 'ShippedAt' });
    expect(fragment.personalData?.find((r) => r.model === '@spinajs/queue:JobModel' && !r.column)).to.include({ subject: true }).and.not.have.property('subjectType');
  });

  it('reads a class registered through a cast, parentheses, satisfies or a non-null assertion, and warns nothing for it', () => {
    expect(fragment.personalData?.filter((r) => r.model.startsWith('privacy-pkg:Cast')).map((r) => [r.model, r.subject ?? false, r.column ?? null])).to.deep.equal([
      ['privacy-pkg:CastAs', true, null],
      ['privacy-pkg:CastParen', true, null],
      ['privacy-pkg:CastSatisfies', false, 'Email'],
      ['privacy-pkg:CastNonNull', false, 'Email'],
    ]);
    expect(fragment.diagnostics.filter((d) => d.code === 'PRV001').map((d) => d.source?.file)).to.deep.equal(['src/loop.ts', 'src/loop.ts']);
  });

  it('warns PRV001 at a registerDataSubject or registerPersonalData call whose argument names no class, and records nothing for it', () => {
    expect(fragment.personalData?.some((r) => r.model === 'privacy-pkg:Visitor')).to.equal(false);
    expect(fragment.diagnostics.filter((d) => d.code === 'PRV001')).to.deep.equal([
      {
        code: 'PRV001',
        severity: 'warning',
        message:
          'registerDataSubject() is called with an argument that names no class, so the build cannot tell which model it marks: the manifest does not list that personal data and the data map leaves it out. Call registerDataSubject once per class, with the class',
        source: { file: 'src/loop.ts', line: 10, col: 52, package: 'privacy-pkg' },
      },
      {
        code: 'PRV001',
        severity: 'warning',
        message:
          'registerPersonalData() is called with an argument that names no class, so the build cannot tell which model it marks: the manifest does not list that personal data and the data map leaves it out. Call registerPersonalData once per class, with the class',
        source: { file: 'src/loop.ts', line: 11, col: 53, package: 'privacy-pkg' },
      },
    ]);
  });

  it('warns no PRV001 in @spinajs/privacy, whose decorators pass the decorated class through', () => {
    const loaded = createProgramFromTsconfig('test/fixtures/privacy-pkg/tsconfig.json');
    const owner = createContext(loaded, PRIVACY, 'test/fixtures/privacy-pkg');
    personalDataOf(owner, loaded.sourceFiles, []);
    expect(owner.diagnostics.filter((d) => d.code === 'PRV001')).to.deep.equal([]);
  });

  it('does not read @PersonalData.Model as the ORM @Model', () => {
    expect(fragment.models.find((m) => m.className === 'Newsletter')?.tableName).to.equal('newsletters');
    expect(fragment.models.some((m) => m.className === 'Billed')).to.equal(false);
  });

  it('leaves the section out for a package without personal data', async () => {
    expect(await analyze('cache-pkg')).to.not.have.property('personalData');
  });
});
