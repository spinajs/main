import { expect } from 'chai';
import 'mocha';
import { diffManifest, failsOn, renderMarkdown } from '../src/index.js';
import type { AuthzPermissionInput, Change, Manifest, PersonalDataEntry } from '../src/index.js';
import { manifestWith, src } from './support.js';

const declared = (...personalData: PersonalDataEntry[]): Manifest => manifestWith({ personalData });
const column = (model: string, name: string, over: Partial<PersonalDataEntry> = {}): PersonalDataEntry => ({ model, column: name, source: src(), ...over });
const rows = (base: Manifest, head: Manifest): Change[] => diffManifest(base, head).changes.filter((c) => c.section === 'personalData');
const widened = (before: Partial<PersonalDataEntry>, after: Partial<PersonalDataEntry>): boolean | undefined =>
  rows(declared(column('app:Order', 'DeliveryAddress', before)), declared(column('app:Order', 'DeliveryAddress', after)))[0]?.widening;

describe('diffManifest personalData', () => {
  it('lists an added column entry as added, not widening', () => {
    const head = declared(column('app:User', 'Email', { category: 'contact', retention: '2y' }));
    expect(rows(manifestWith(), head)).to.deep.equal([{ section: 'personalData', kind: 'added', id: 'column app:User.Email', breaking: false, detail: 'now personal data (category contact, retention 2y)' }]);
    expect(diffManifest(manifestWith(), head)).to.not.have.property('widening');
    expect(rows(manifestWith(), declared({ model: 'app:User', subject: true, source: src() }))[0]?.detail).to.equal('now a data subject');
  });

  it('lists a removed column entry as a widening removal, so --fail-on widening fails and --fail-on breaking does not', () => {
    const diff = diffManifest(declared(column('app:User', 'Email', { category: 'contact' })), manifestWith());
    expect(diff.changes).to.deep.equal([{ section: 'personalData', kind: 'removed', id: 'column app:User.Email', breaking: false, widening: true, detail: 'no longer personal data: export, erasure and retention skip it' }]);
    expect([diff.breaking, diff.widening]).to.deep.equal([false, true]);
    expect([failsOn(diff, 'widening'), failsOn(diff, 'breaking')]).to.deep.equal([true, false]);
  });

  it('keys model and subject entries apart from column entries', () => {
    const base = declared({ model: 'app:User', subject: true, subjectType: 'user', source: src() }, { model: 'app:Newsletter', erase: 'delete', source: src() });
    expect(rows(base, manifestWith()).map((c) => [c.id, c.widening, c.detail])).to.deep.equal([
      ['model app:Newsletter', true, 'no longer personal data: export, erasure and retention skip it'],
      ['subject app:User', true, 'no longer a data subject'],
    ]);
  });

  it('flags a loosened declaration as widening and a tightened or neutral one as not', () => {
    expect(widened({ erase: 'delete' }, { erase: 'blank' }), 'erase delete -> blank').to.equal(true);
    expect(widened({ erase: 'delete' }, {}), 'erase delete -> default').to.equal(true);
    expect(widened({ retention: '2y' }, { retention: '7y' }), 'retention 2y -> 7y').to.equal(true);
    expect(widened({ retention: '2y' }, {}), 'retention removed').to.equal(true);
    expect(widened({ retention: '2y' }, { retention: 'P2Y' }), 'retention 2y -> P2Y').to.equal(true);
    expect(widened({ retention: '2y', retentionFrom: 'CreatedAt' }, { retention: '2y', retentionFrom: 'ClosedAt' }), 'retentionFrom changed').to.equal(true);
    expect(widened({ category: 'contact' }, { category: 'credential' }), 'category -> credential').to.equal(true);

    expect(widened({ retention: '7y' }, { retention: '2y' }), 'retention 7y -> 2y').to.equal(undefined);
    expect(widened({ retention: '90d' }, { retention: '2160h' }), 'retention 90d -> 2160h').to.equal(undefined);
    expect(widened({ retention: '1.5w' }, { retention: '10 D' }), 'retention 1.5w -> 10 D').to.equal(undefined);
    expect(widened({ category: 'contact' }, { category: 'identity' }), 'category contact -> identity').to.equal(undefined);
    expect(widened({ erase: 'blank' }, { erase: 'delete' }), 'erase blank -> delete').to.equal(undefined);
    expect(widened({ retention: '1y' }, { retention: '366d' }), 'retention 1y -> 366d').to.equal(true);
    expect(widened({ retention: '1.5y' }, { retention: '2y' }), 'retention 1.5y is no privacy duration').to.equal(true);
    expect(widened({ retention: '2y' }, { retention: '1.5y' }), 'retention 2y -> 1.5y, no privacy duration').to.equal(true);
    expect(widened({ retention: '1y' }, { retention: '365d' }), 'retention 1y -> 365d').to.equal(undefined);
    expect(widened({ category: 'contact' }, { category: 'contact', retention: '2y' }), 'retention added').to.equal(undefined);
    expect(widened({ category: 'credential', purpose: 'a' }, { category: 'credential', purpose: 'b' }), 'credential stays credential').to.equal(undefined);
    expect(widened({ retention: 'P2Y', purpose: 'a' }, { retention: 'P2Y', purpose: 'b' }), 'unparseable retention unchanged').to.equal(undefined);
  });

  it('flags an added model retentionFrom that moves the start of an inherited column retention', () => {
    const col = column('app:Order', 'DeliveryAddress', { category: 'address', retention: '2y' });
    const added = rows(declared(col), declared({ model: 'app:Order', retentionFrom: 'ClosedAt', source: src() }, col));
    expect(added.map((c) => [c.id, c.widening])).to.deep.equal([['model app:Order', true]]);
    const own = column('app:Order', 'DeliveryAddress', { category: 'address', retention: '2y', retentionFrom: 'CreatedAt' });
    expect(rows(declared(own), declared({ model: 'app:Order', retentionFrom: 'ClosedAt', source: src() }, own))[0]?.widening).to.equal(undefined);
  });

  it('joins the changed facets of one entry into one row', () => {
    const changed = rows(declared(column('app:Order', 'DeliveryAddress', { retention: '2y', purpose: 'shipping' })), declared(column('app:Order', 'DeliveryAddress', { retention: '7y', category: 'address' })));
    expect(changed).to.deep.equal([{ section: 'personalData', kind: 'changed', id: 'column app:Order.DeliveryAddress', breaking: false, widening: true, detail: 'category changed from none to address; retention changed from 2y to 7y; purpose changed from shipping to none' }]);
  });

  it('gives no row for equal sections or for a section absent on both sides', () => {
    const same = declared(column('app:User', 'Email', { category: 'contact', retention: '2y' }), { model: 'app:User', subject: true, source: src() });
    expect(rows(same, declared(...(same.personalData ?? [])))).to.deep.equal([]);
    expect(rows(manifestWith(), manifestWith())).to.deep.equal([]);
    expect(rows(declared(column('app:User', 'Email', { erase: 'blank' })), declared(column('app:User', 'Email')))).to.deep.equal([]);
  });

  describe('renderMarkdown', () => {
    const loosened = diffManifest(declared(column('app:Order', 'DeliveryAddress', { retention: '2y' })), declared(column('app:Order', 'DeliveryAddress', { retention: '7y' })));

    it('shows the rows under personalData with the widening mark', () => {
      expect(renderMarkdown(loosened)).to.contain('### personalData\n\n| Change | Id | Breaking | Detail |\n| --- | --- | --- | --- |\n| changed | `column app:Order.DeliveryAddress` | no | retention changed from 2y to 7y (widening) |');
    });

    it('names a personal-data widening alone without claiming an access widening', () => {
      const md = renderMarkdown(loosened);
      expect(md).to.contain('Personal data: a declaration was removed or loosened (see personalData)');
      expect(md).to.not.contain('Access:');
    });

    it('prints no personal-data line for an access widening alone', () => {
      const permissions: AuthzPermissionInput = { rows: [{ holder: 'role:clerk', permission: 'order:read', before: 'never', after: 'always', widening: true }] };
      const md = renderMarkdown(diffManifest(manifestWith(), manifestWith(), { permissions }));
      expect(md).to.contain('Access: widened');
      expect(md).to.not.contain('Personal data:');
    });

    it('prints both reasons when access and personal data both widen', () => {
      const permissions: AuthzPermissionInput = { rows: [{ holder: 'role:clerk', permission: 'order:read', before: 'never', after: 'always', widening: true }] };
      const md = renderMarkdown(diffManifest(declared(column('app:User', 'Email')), manifestWith(), { permissions }));
      expect(md).to.contain('Access: widened, or a widening could not be ruled out (see authz)');
      expect(md).to.contain('Personal data: a declaration was removed or loosened (see personalData)');
    });
  });
});
