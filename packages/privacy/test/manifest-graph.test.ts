import * as chai from 'chai';
import 'mocha';
import { InvalidArgument } from '@spinajs/exceptions';
import { readManifest } from '@spinajs/manifest';
import type { Manifest, ModelColumn, ModelEntry, ModelRelation } from '@spinajs/manifest';

import { cascadePlan, graphFromManifest, graphFromOrm } from '../src/index.js';
import type { PersonalDataRegistry, RelationGraph } from '../src/index.js';
import { personalModelsFromManifest, planFromManifest } from '../src/manifest-graph.js';
import { personalModelsOf } from '../src/service.js';
import { GRAPH_MODELS } from './models/graph.js';
import { Device, Newsletter, Order, OrderNote, Phonebook, User } from './models/shop.js';
import { boot, shutdown } from './support/db.js';
import { FIXTURE_MANIFEST } from './support/manifest.js';

const expect = chai.expect;

const withoutNullable = (graph: RelationGraph): RelationGraph => ({ models: graph.models, edges: graph.edges.map((e) => ({ ...e, nullable: undefined })) });

function idColumn(manifest: Manifest): ModelColumn {
  const column = manifest.models.flatMap((m) => m.columns).find((c) => c.primary);
  if (!column) throw new Error('the fixture has no primary key column');
  return column;
}

function modelEntry(manifest: Manifest, className: string, relations: ModelRelation[]): ModelEntry {
  return { id: `app:${className}`, className, tableName: className.toLowerCase(), columns: [idColumn(manifest)], relations, source: manifest.models[0].source };
}

describe('graphFromManifest', function () {
  this.timeout(30000);

  let manifest: Manifest;
  let registry: PersonalDataRegistry;

  before(async () => {
    manifest = await readManifest(FIXTURE_MANIFEST);
    registry = await boot({ extra: [...GRAPH_MODELS.keys()] });
  });
  after(shutdown);

  it('parity: reads the same graph and the same plans as graphFromOrm, nullability aside', () => {
    const built = withoutNullable(graphFromManifest(manifest));
    const runtime = withoutNullable(graphFromOrm([User, Order, OrderNote, Newsletter, Device, Phonebook, ...GRAPH_MODELS.keys()]));
    expect(built).to.deep.eq(runtime);
    const personal = personalModelsOf(registry);
    for (const subject of personal.subjects) expect(cascadePlan(built, subject, personal), subject).to.deep.eq(cascadePlan(runtime, subject, personal));
  });

  it("reads the personal models and the subject types the registry resolves at run time from the manifest's personalData", () => {
    const sorted = (columns: readonly string[]): string[] => [...columns].sort();
    const runtime = personalModelsOf(registry);
    const built = personalModelsFromManifest(manifest);
    expect(built.subjects).to.deep.eq(runtime.subjects);
    expect([...built.personal].map(([id, p]) => [id, p.erase, sorted(p.columns)]).sort()).to.deep.eq([...runtime.personal].map(([id, p]) => [id, p.erase, sorted(p.columns)]).sort());
    expect([...built.types]).to.have.deep.members(registry.subjects().map((s) => [s.type, s.id]));
  });

  it('takes an absent primary key from the target or the owner, and an absent many-to-many foreign key from the target', () => {
    const graph = graphFromManifest({
      ...manifest,
      models: [
        modelEntry(manifest, 'Person', [{ name: 'Groups', kind: 'hasManyToMany', target: 'Group', junction: { model: 'Seat', sourceKey: 'PersonId', targetKey: 'GroupId' } }]),
        modelEntry(manifest, 'Group', [{ name: 'Notes', kind: 'hasMany', target: 'Note', foreignKey: 'GroupId' }]),
        modelEntry(manifest, 'Seat', []),
        modelEntry(manifest, 'Note', [{ name: 'Author', kind: 'forwardBelongsTo', target: 'Person', foreignKey: 'AuthorId' }]),
      ],
    });
    const id = idColumn(manifest).name;
    expect(graph.edges).to.deep.eq([
      { from: 'Note', column: 'AuthorId', to: 'Person', toColumn: id, nullable: undefined },
      { from: 'Note', column: 'GroupId', to: 'Group', toColumn: id, nullable: undefined },
      { from: 'Seat', column: 'GroupId', to: 'Group', toColumn: id, nullable: undefined, via: 'Seat' },
      { from: 'Seat', column: 'PersonId', to: 'Person', toColumn: id, nullable: undefined, via: 'Seat' },
    ]);
  });

  it('keeps the keys a relation states, also when they are not the primary key', () => {
    const graph = graphFromManifest({
      ...manifest,
      models: [
        modelEntry(manifest, 'Person', [{ name: 'Groups', kind: 'hasManyToMany', target: 'Group', foreignKey: 'Code', primaryKey: 'Uuid', junction: { model: 'Seat', sourceKey: 'PersonUuid', targetKey: 'GroupCode' } }]),
        modelEntry(manifest, 'Group', [{ name: 'Notes', kind: 'hasMany', target: 'Note', foreignKey: 'GroupCode', primaryKey: 'Code' }]),
        modelEntry(manifest, 'Seat', []),
        modelEntry(manifest, 'Note', [{ name: 'Author', kind: 'belongsTo', target: 'Person', foreignKey: 'AuthorUuid', primaryKey: 'Uuid' }]),
      ],
    });
    expect(graph.edges).to.deep.eq([
      { from: 'Note', column: 'AuthorUuid', to: 'Person', toColumn: 'Uuid', nullable: undefined },
      { from: 'Note', column: 'GroupCode', to: 'Group', toColumn: 'Code', nullable: undefined },
      { from: 'Seat', column: 'GroupCode', to: 'Group', toColumn: 'Code', nullable: undefined, via: 'Seat' },
      { from: 'Seat', column: 'PersonUuid', to: 'Person', toColumn: 'Uuid', nullable: undefined, via: 'Seat' },
    ]);
  });

  it('refuses a relation to a model the manifest does not list, and two models of one class name', () => {
    const lonely = { ...manifest, models: [modelEntry(manifest, 'Note', [{ name: 'Author', kind: 'belongsTo', target: 'Person', foreignKey: 'AuthorId' }])] };
    expect(() => graphFromManifest(lonely)).to.throw(InvalidArgument, /the target of relation Note.Author, Person, is no model of the manifest/);
    const twice = { ...manifest, models: [modelEntry(manifest, 'Note', []), { ...modelEntry(manifest, 'Note', []), id: 'other:Note' }] };
    expect(() => graphFromManifest(twice)).to.throw(InvalidArgument, /app:Note and other:Note are both named Note/);
  });

  it('plans a subject type from the manifest alone, and leaves every key into a delete step blocked as of unknown nullability', () => {
    const plan = planFromManifest(manifest, 'users');
    expect(plan.subject).to.eq('User');
    expect(plan.steps.find((s) => s.model === 'OrderItem')?.onlyThrough).to.deep.eq(['ReviewerId']);
    const tagged = {
      ...manifest,
      models: [...manifest.models, modelEntry(manifest, 'NewsletterTag', [{ name: 'Newsletter', kind: 'belongsTo', target: 'Newsletter', foreignKey: 'NewsletterId' }])],
    };
    expect(planFromManifest(tagged, 'users').blocked.map((b) => [b.model, b.edge?.column, b.reason])).to.deep.eq([['NewsletterTag', 'NewsletterId', 'unknown-nullability']]);
    expect(() => planFromManifest(manifest, 'robots')).to.throw(/no @DataSubject model of the manifest has the type robots; known: customers, users/);
  });
});
