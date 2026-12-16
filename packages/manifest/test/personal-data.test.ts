import { expect } from 'chai';
import 'mocha';
import { mergeFragments, validateFragment, validateManifest } from '../src/index.js';
import type { PersonalDataEntry } from '../src/index.js';
import { fragment, src } from './support.js';

const meta = { app: { name: 'app', version: '1.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '2026-12-15T00:00:00.000Z' };
const row = (model: string, over: Partial<PersonalDataEntry> = {}): PersonalDataEntry => ({ model, source: src(model.slice(0, model.indexOf(':'))), ...over });

describe('personalData', () => {
  it('validates a fragment with subjects, personal models and personal columns', () => {
    const rows = [
      row('crm:User', { subject: true, subjectType: 'customer' }),
      row('crm:User', { column: 'Email', category: 'contact', erasedValue: 'unique', retention: '2y', retentionFrom: 'CreatedAt', purpose: 'login' }),
      row('crm:User', { column: 'Name', category: 'identity', erasedValue: 'constant' }),
      row('crm:Newsletter', { erase: 'delete', retention: '90d' }),
    ];
    expect(validateFragment(fragment('crm', { personalData: rows }))).to.deep.equal([]);
  });

  it('refuses an erase mode other than blank or delete', () => {
    const bad: unknown = { ...fragment('crm'), personalData: [{ model: 'crm:Newsletter', erase: 'archive', source: src('crm') }] };
    expect(validateFragment(bad)).to.not.deep.equal([]);
  });

  it('refuses an erased value recorded as anything but unique or constant', () => {
    const bad: unknown = { ...fragment('crm'), personalData: [{ model: 'crm:User', column: 'Email', erasedValue: 'erased', source: src('crm') }] };
    expect(validateFragment(bad)).to.not.deep.equal([]);
  });

  it('refuses an entry without a model', () => {
    const bad: unknown = { ...fragment('crm'), personalData: [{ column: 'Email', source: src('crm') }] };
    expect(validateFragment(bad)).to.not.deep.equal([]);
  });

  it('refuses a subject flag that is not true', () => {
    const bad: unknown = { ...fragment('crm'), personalData: [{ model: 'crm:User', subject: false, source: src('crm') }] };
    expect(validateFragment(bad)).to.not.deep.equal([]);
  });

  it('merges dependencies first, then the app, and the merged manifest validates', () => {
    const merged = mergeFragments(
      fragment('app', { personalData: [row('app:Order', { column: 'DeliveryAddress', category: 'address' })] }),
      [fragment('crm', { personalData: [row('crm:User', { subject: true }), row('crm:User', { column: 'Email', category: 'contact' })] })],
      meta,
    );
    expect(merged.personalData?.map((p) => [p.model, p.column ?? null])).to.deep.equal([
      ['crm:User', null],
      ['crm:User', 'Email'],
      ['app:Order', 'DeliveryAddress'],
    ]);
    expect(validateManifest(merged)).to.deep.equal([]);
  });

  it('omits the section when no fragment declares personal data, so the hash is unchanged', () => {
    const without = mergeFragments(fragment('app'), [fragment('crm')], meta);
    expect(without).to.not.have.property('personalData');
    const withEmpty = mergeFragments(fragment('app', { personalData: [] }), [fragment('crm')], meta);
    expect(withEmpty.hash).to.equal(without.hash);
  });
});
