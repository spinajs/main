import { expect } from 'chai';
import 'mocha';
import { dataMap, dataMapMarkdown } from '../src/index.js';
import type { ModelEntry, PersonalDataEntry } from '../src/index.js';
import { manifestWith, src } from './support.js';

const model = (id: string, tableName: string, over: Partial<ModelEntry> = {}): ModelEntry => ({ id, className: id.slice(id.indexOf(':') + 1), tableName, columns: [], relations: [], source: src(), ...over });
const row = (id: string, over: Partial<PersonalDataEntry> = {}): PersonalDataEntry => ({ model: id, source: src(), ...over });

const manifest = manifestWith({
  hash: 'f'.repeat(64),
  models: [
    model('crm:User', 'users', { connection: 'main', accessResource: 'user' }),
    model('app:Order', 'orders', { tenant: { isolation: 'schema' } }),
    model('app:Newsletter', 'newsletters'),
    model('app:Product', 'products'),
    model('app:Customer', 'customers'),
  ],
  personalData: [
    row('crm:User', { subject: true }),
    row('app:Customer', { subject: true }),
    row('crm:User', { column: 'Phone', category: 'contact', purpose: 'support | sales\nteam' }),
    row('crm:User', { column: 'Email', category: 'contact', erasedValue: 'unique', retention: '2y' }),
    row('app:Order', { column: 'DeliveryAddress' }),
    row('app:Newsletter', { erase: 'delete', retention: '90d', purpose: 'marketing' }),
  ],
});

describe('data map', () => {
  it('lists the data subjects and the personal models sorted by model id, with facts copied from the models, and no subject-only model', () => {
    expect(dataMap(manifest)).to.deep.equal({
      subjects: [
        { model: 'app:Customer', type: 'customers' },
        { model: 'crm:User', type: 'users' },
      ],
      models: [
        { model: 'app:Newsletter', table: 'newsletters', erase: 'delete', columns: [], retention: '90d', purpose: 'marketing' },
        { model: 'app:Order', table: 'orders', erase: 'blank', columns: [{ column: 'DeliveryAddress', category: '?' }], tenant: true },
        {
          model: 'crm:User',
          table: 'users',
          connection: 'main',
          erase: 'blank',
          columns: [
            { column: 'Email', category: 'contact', retention: '2y' },
            { column: 'Phone', category: 'contact', purpose: 'support | sales\nteam' },
          ],
          accessResource: 'user',
        },
      ],
      manifestHash: 'f'.repeat(64),
    });
  });

  it('names a subject by its declared type, and the app overrides a dependency declaration of the same key', () => {
    const map = dataMap({
      ...manifest,
      personalData: [
        row('crm:User', { subject: true, subjectType: 'customer' }),
        row('crm:User', { column: 'Email', category: 'contact' }),
        row('crm:User', { column: 'Email', category: 'identity' }),
      ],
    });
    expect(map.subjects).to.deep.equal([{ model: 'crm:User', type: 'customer' }]);
    expect(map.models.map((m) => m.columns)).to.deep.equal([[{ column: 'Email', category: 'identity' }]]);
  });

  it('keeps a declaration of a model the manifest does not list, with an empty table', () => {
    const map = dataMap({ ...manifest, personalData: [row('gone:Lead', { column: 'Email', category: 'contact' })] });
    expect(map.models).to.deep.equal([{ model: 'gone:Lead', table: '', erase: 'blank', columns: [{ column: 'Email', category: 'contact' }] }]);
  });

  it('renders the data map as Markdown, one section and one column table per model', () => {
    expect(dataMapMarkdown(dataMap(manifest))).to.equal(
      [
        '# Personal data map',
        '',
        `Manifest \`${'f'.repeat(64)}\`.`,
        '',
        '## Data subjects',
        '',
        '| Model | Type |',
        '| --- | --- |',
        '| app:Customer | customers |',
        '| crm:User | users |',
        '',
        '## app:Newsletter',
        '',
        '- Table: `newsletters`',
        '- Erasure: delete',
        '- Retention: 90d',
        '- Purpose: marketing',
        '',
        '## app:Order',
        '',
        '- Table: `orders`',
        '- Erasure: blank',
        '- Tenant model',
        '',
        '| Column | Category | Retention | Purpose |',
        '| --- | --- | --- | --- |',
        '| DeliveryAddress | ? |  |  |',
        '',
        '## crm:User',
        '',
        '- Table: `users`',
        '- Connection: `main`',
        '- Erasure: blank',
        '- Access resource: `user`',
        '',
        '| Column | Category | Retention | Purpose |',
        '| --- | --- | --- | --- |',
        '| Email | contact | 2y |  |',
        '| Phone | contact |  | support \\| sales team |',
        '',
      ].join('\n'),
    );
  });

  it('says so when the manifest declares no personal data', () => {
    const map = dataMap({ ...manifest, personalData: undefined });
    expect(map).to.deep.equal({ subjects: [], models: [], manifestHash: 'f'.repeat(64) });
    expect(dataMapMarkdown(map)).to.equal(['# Personal data map', '', `Manifest \`${'f'.repeat(64)}\`.`, '', 'No personal data is declared.', ''].join('\n'));
  });
});
