import * as chai from 'chai';
import 'mocha';
import { IREvaluator, MemoryTupleSource, mergeFragments, validateIR } from '@spinajs/authz-ir';
import type { IRFragment } from '@spinajs/authz-ir';
import { AuthzConfigError } from '@spinajs/authz';
import type { ChangeRecord } from '@spinajs/authz';
import { Model, ModelBase, Primary } from '@spinajs/orm';

import { AccessResource, Owner, Parent, Relation, Self, entryOf, ormToIR, registerAccessResource, registerParentSource } from '../src/index.js';
import type { ParentSource } from '../src/index.js';
import { nameOf, resetRegistry, tableParents } from '../src/registry.js';
import type { ModelClass } from '../src/registry.js';
import { ColumnHistoryContributor } from '../src/replay/column-source.js';

const expect = chai.expect;

describe('authz-orm: ormToIR', () => {
  afterEach(() => resetRegistry());

  it('turns @Parent, @Owner, @Self and @Relation into column relations of the type', () => {
    @AccessResource('invoice')
    class Invoice extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
      @Owner() public author_id: string;
      @Relation('reviewer', { typeColumn: 'reviewer_type' }) public reviewer_id: string;
    }
    @AccessResource('profile')
    class Profile extends ModelBase {
      @Primary() public id: number;
      @Self() public user_id: string;
    }
    expect(ormToIR({ classes: [Invoice, Profile], principalTypes: ['user', 'service'] })).to.deep.equal([
      {
        model: 'orm:Invoice',
        types: {
          invoice: {
            relations: {
              parent: { allowed: ['project'], source: { kind: 'column', model: 'Invoice', column: 'project_id' } },
              owner: { allowed: ['user'], source: { kind: 'column', model: 'Invoice', column: 'author_id' }, companionsHold: true },
              reviewer: { allowed: ['user', 'service'], source: { kind: 'column', model: 'Invoice', column: 'reviewer_id', typeColumn: 'reviewer_type' }, companionsHold: true },
            },
            permissions: {},
          },
        },
      },
      { model: 'orm:Profile', types: { profile: { relations: { self: { allowed: ['user'], source: { kind: 'column', model: 'Profile', column: 'user_id' }, companionsHold: true } }, permissions: {} } } },
    ]);
  });

  it('reads every parent column of a multi-parent model and the ancestor closure as parent', () => {
    @AccessResource('file')
    class File extends ModelBase {
      @Primary() public id: number;
      @Parent('folder') public folder_id: number;
      @Parent('org') public org_id: number;
    }
    const [f] = ormToIR({ classes: [File] });
    expect(f.types!.file.relations).to.deep.equal({
      parent_folder_id: { allowed: ['folder'], source: { kind: 'column', model: 'File', column: 'folder_id' } },
      parent_org_id: { allowed: ['org'], source: { kind: 'column', model: 'File', column: 'org_id' } },
      parent: { allowed: ['folder', 'org'], source: { kind: 'ancestor', via: 'orm' } },
    });
  });

  it('includes inherited decorators and registerAccessResource options, and every registered class by default', () => {
    class Base extends ModelBase {
      @Primary() public id: number;
      @Owner() public owner_id: string;
    }
    class Job extends Base {
      @Primary() public id: number;
    }
    registerAccessResource(Job, 'job', { parents: [{ column: 'queue_id', type: 'queue' }] });
    const fragments = ormToIR();
    expect(fragments.map((f) => f.model)).to.deep.equal(['orm:Job']);
    expect(Object.keys(fragments[0].types!.job.relations)).to.deep.equal(['parent', 'owner']);
  });

  /**
   * A parentless ArchivedJob and Job `@Parent('project')` on one table, `first` registered first; the tenant column is
   * derived for `derivedFor`. ArchivedJob comes first in the name order `compileDomainPolicy` merges fragments in.
   */
  function withTenantJobs(derivedFor: 'ArchivedJob' | 'both' | 'none', body: (Job: ModelClass, ArchivedJob: ModelClass) => void, first: 'ArchivedJob' | 'Job' = 'ArchivedJob'): void {
    const derived = new Set<unknown>();
    // As @spinajs/tenancy-orm/authz derives the tenant column for the classes of a tenant model.
    const tenantColumn: ParentSource = (model) => (derived.has(model) ? [{ property: 'tenant_id', column: 'tenant_id', type: 'tenant', nullable: false }] : []);
    registerParentSource(tenantColumn);
    try {
      @Model('ir_jobs')
      class ArchivedJob extends ModelBase {
        @Primary() public id: number;
      }
      @Model('ir_jobs')
      class Job extends ModelBase {
        @Primary() public id: number;
        @Parent('project') public project_id: number;
      }
      for (const cls of first === 'ArchivedJob' ? [ArchivedJob, Job] : [Job, ArchivedJob]) AccessResource('job')(cls);
      if (derivedFor !== 'none') derived.add(ArchivedJob);
      if (derivedFor === 'both') derived.add(Job);
      // Again: clears the entries built while the classes were decorated, before `derived` named them.
      registerParentSource(tenantColumn);
      body(Job, ArchivedJob);
    } finally {
      derived.clear();
      registerParentSource(tenantColumn);
    }
  }

  it('gives a class with only derived parents the parents of its table, named as every class there names them, so the classes agree', () => {
    withTenantJobs('both', (Job, ArchivedJob) => {
      const fragments = ormToIR();
      // Before the fix, the parentless class's fragment came first and mergeFragments kept its `parent`.
      expect(fragments.map((f) => f.model)).to.deep.equal(['orm:ArchivedJob', 'orm:Job']);
      const { ir, conflicts } = mergeFragments(fragments);
      expect(conflicts).to.deep.equal([]);
      expect(ir.types.job.relations).to.deep.include({
        parent_project_id: { allowed: ['project'], source: { kind: 'column', model: Job.name, column: 'project_id' } },
        // Both classes have the column: the one whose name sorts first.
        parent_tenant_id: { allowed: ['tenant'], source: { kind: 'column', model: ArchivedJob.name, column: 'tenant_id' } },
        parent: { allowed: ['project', 'tenant'], source: { kind: 'ancestor', via: 'orm' } },
      });
    });
  });

  for (const first of ['ArchivedJob', 'Job'] as const) {
    it(`gives every class of one table the parents derived for any of them, ${first} registered first, so their fragments agree`, () => {
      withTenantJobs(
        'ArchivedJob',
        (Job, ArchivedJob) => {
          const { ir, conflicts } = mergeFragments(ormToIR());
          expect(conflicts).to.deep.equal([]);
          expect(ir.types.job.relations).to.deep.include({
            parent_project_id: { allowed: ['project'], source: { kind: 'column', model: nameOf(Job), column: 'project_id' } },
            parent_tenant_id: { allowed: ['tenant'], source: { kind: 'column', model: nameOf(ArchivedJob), column: 'tenant_id' } },
            parent: { allowed: ['project', 'tenant'], source: { kind: 'ancestor', via: 'orm' } },
          });
        },
        first,
      );
    });
  }

  it('names a parent column after the same class whichever class of the table registered first, so the policy hash does not depend on it', () => {
    type Tasks = Record<'ArchivedTask' | 'Task' | 'Task2', ModelClass>;
    const compiled = (order: (classes: Tasks) => readonly ModelClass[]): string => {
      resetRegistry();
      @Model('ir_tasks')
      class ArchivedTask extends ModelBase {
        @Primary() public id: number;
      }
      @Model('ir_tasks')
      class Task extends ModelBase {
        @Primary() public id: number;
        @Parent('project') public project_id: number;
      }
      @Model('ir_tasks')
      class Task2 extends ModelBase {
        @Primary() public id: number;
        @Parent('project') public project_id: number;
      }
      for (const cls of order({ ArchivedTask, Task, Task2 })) AccessResource('task')(cls);
      return JSON.stringify(ormToIR().sort((a, b) => (a.model < b.model ? -1 : 1)));
    };
    expect(compiled((c) => [c.ArchivedTask, c.Task2, c.Task])).to.equal(compiled((c) => [c.ArchivedTask, c.Task, c.Task2]));
    expect(compiled((c) => [c.Task2, c.Task, c.ArchivedTask])).to.include('"model":"Task","column":"project_id"').and.not.include('"model":"Task2"');
  });

  it('names a derived parent only the class without @Parent has after that class, as the changelog logs it and replay reads it', () => {
    withTenantJobs('ArchivedJob', (Job, ArchivedJob) => {
      const { relations } = mergeFragments(ormToIR()).ir.types.job;
      expect(relations.parent_project_id?.source).to.deep.equal({ kind: 'column', model: Job.name, column: 'project_id' });
      expect(relations.parent_tenant_id?.source).to.deep.equal({ kind: 'column', model: ArchivedJob.name, column: 'tenant_id' });
      const replay = new ColumnHistoryContributor();
      const add: ChangeRecord = { seq: 1, at: new Date(0), kind: 'column', op: 'add', key: 'job:j1#parent', payload: { model: ArchivedJob.name, column: 'tenant_id', old: null, new: { type: 'tenant', id: 't1' } }, before: null, actor: null, traceId: null };
      expect(replay.edges(add).map((e) => e.relation)).to.deep.equal(['parent_tenant_id']);
      expect(replay.parts('job', 'parent', { kind: 'ancestor', via: 'orm' })).to.have.members(['parent_project_id', 'parent_tenant_id']);
    });
  });

  it('gives a class without parents the declared parent of its table, as it writes by it', () => {
    withTenantJobs('none', (Job) => {
      const fragments = ormToIR();
      const parent = { allowed: ['project'], source: { kind: 'column', model: Job.name, column: 'project_id' } };
      expect(fragments.map((f) => f.types!.job.relations.parent)).to.deep.equal([parent, parent]);
      expect(mergeFragments(fragments).conflicts).to.deep.equal([]);
    });
  });

  it('refuses a derived parent of a class without @Parent on a column another class of the table declares as a parent of another type', () => {
    const tenantColumn: ParentSource = (model) => (typeof model === 'function' && model.name === 'ArchivedClashJob' ? [{ property: 'tenant_id', column: 'tenant_id', type: 'tenant', nullable: false }] : []);
    registerParentSource(tenantColumn);
    @Model('ir_clash_jobs')
    @AccessResource('clash_job')
    class ArchivedClashJob extends ModelBase {
      @Primary() public id: number;
    }
    @Model('ir_clash_jobs')
    @AccessResource('clash_job')
    class ClashJob extends ModelBase {
      @Primary() public id: number;
      @Parent('org') public tenant_id: string;
    }
    expect(() => ormToIR({ classes: [ArchivedClashJob, ClashJob] })).to.throw(AuthzConfigError, "parent column tenant_id is @Parent('org') on ClashJob and derived as 'tenant'");
  });

  it('refuses classes of one table that declare different @Parent columns, naming both, whichever registered first', () => {
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const;
    for (const order of orders) {
      resetRegistry();
      @Model('ir_z_jobs')
      class ZArchived extends ModelBase {
        @Primary() public id: number;
      }
      @Model('ir_z_jobs')
      class ZJob extends ModelBase {
        @Primary() public id: number;
        @Parent('project') public project_id: number;
      }
      @Model('ir_z_jobs')
      class ZJob2 extends ModelBase {
        @Primary() public id: number;
        @Parent('project') public project_id: number;
        @Parent('team') public team_id: number;
      }
      const classes = [ZArchived, ZJob, ZJob2];
      for (const i of order) AccessResource('z_job')(classes.at(i)!);
      const clash = `${nameOf(ZJob2)} declares @Parent team_id ('team') and ${nameOf(ZJob)} has no parent on that column`;
      for (const cls of classes) expect(() => tableParents(cls, entryOf(cls)!), `${order.join()}: ${cls.name}`).to.throw(AuthzConfigError, clash);
      expect(() => ormToIR(), order.join()).to.throw(AuthzConfigError, clash);
    }
  });

  it('refuses classes of one table that declare one @Parent column as different types', () => {
    @Model('ir_y_jobs')
    @AccessResource('y_job')
    class YJob extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public owner_id: number;
    }
    @Model('ir_y_jobs')
    @AccessResource('y_job')
    class YJob2 extends ModelBase {
      @Primary() public id: number;
      @Parent('team') public owner_id: number;
    }
    expect(() => tableParents(YJob, entryOf(YJob)!)).to.throw(AuthzConfigError, `${nameOf(YJob)} declares @Parent owner_id ('project') and ${nameOf(YJob2)} has it as 'team'`);
  });

  it('names an unregistered subclass that adds a @Parent, not its registered ancestor twice', () => {
    @Model('ir_rv')
    @AccessResource('rv')
    class RvA extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
    }
    @Model('ir_rv')
    class RvASub extends RvA {
      @Parent('team') public team_id: number;
    }
    expect(() => tableParents(RvASub, entryOf(RvASub)!)).to.throw(AuthzConfigError, `${nameOf(RvASub)} (resource 'rv'): ${nameOf(RvASub)} declares @Parent team_id ('team') and ${nameOf(RvA)} has no parent on that column`);
  });

  it('refuses an unregistered subclass that declares a @Parent the registered classes of its table do not have, as the rebuild would drop its links', () => {
    @Model('ir_p_tasks')
    @AccessResource('p_task')
    class PTask extends ModelBase {
      @Primary() public id: number;
    }
    @Model('ir_p_tasks')
    class PTaskSub extends PTask {
      @Parent('project') public project_id: number;
    }
    const refused = (): unknown => tableParents(PTaskSub, entryOf(PTaskSub)!);
    expect(refused).to.throw(AuthzConfigError, `${nameOf(PTaskSub)} (resource 'p_task'): ${nameOf(PTaskSub)} has @Parent project_id ('project') and ${nameOf(PTask)}, which the rebuild reads the table by, has no such parent`);
    expect(refused).to.throw(AuthzConfigError, 'or register a ParentSource that derives the column (is its module imported?)');
    expect(tableParents(PTask, entryOf(PTask)!).entry.parents).to.deep.equal([]);
  });

  it('accepts an unregistered subclass that declares only the parents of its table', () => {
    @Model('ir_q_tasks')
    @AccessResource('q_task')
    class QTask extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
    }
    @Model('ir_q_tasks')
    class QTaskSub extends QTask {
      public note: string;
    }
    expect(tableParents(QTaskSub, entryOf(QTaskSub)!).entry.parents.map((p) => p.column)).to.deep.equal(['project_id']);
  });

  it('accepts classes of one table that declare the same @Parent columns while only one of them has a derived parent', () => {
    registerParentSource((model) => (typeof model === 'function' && model.name === 'XJob2' ? [{ property: 'tenant_id', column: 'tenant_id', type: 'tenant', nullable: true }] : []));
    @Model('ir_x_jobs')
    @AccessResource('x_job')
    class XJob extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
    }
    @Model('ir_x_jobs')
    @AccessResource('x_job')
    class XJob2 extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
      public tenant_id: string;
    }
    for (const cls of [XJob, XJob2]) expect(tableParents(cls, entryOf(cls)!).entry.parents.map((p) => p.column), cls.name).to.have.members(['project_id', 'tenant_id']);
  });

  it('accepts a parent one class of the table declares and another derives as the same type', () => {
    registerParentSource((model) => (typeof model === 'function' && model.name === 'DJob2' ? [{ property: 'tenant_id', column: 'tenant_id', type: 'org', nullable: false }] : []));
    @Model('ir_d_jobs')
    @AccessResource('d_job')
    class DJob extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
      @Parent('org') public tenant_id: string;
    }
    @Model('ir_d_jobs')
    @AccessResource('d_job')
    class DJob2 extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
      public tenant_id: string;
    }
    for (const cls of [DJob, DJob2]) expect(tableParents(cls, entryOf(cls)!).entry.parents.map((p) => p.column), cls.name).to.have.members(['project_id', 'tenant_id']);
    expect(mergeFragments(ormToIR()).conflicts).to.deep.equal([]);
  });

  it('merges with a permission fragment into an IR the evaluator reads from columns', async () => {
    @AccessResource('invoice')
    class Invoice extends ModelBase {
      @Primary() public id: number;
      @Parent('project') public project_id: number;
      @Owner() public author_id: string;
    }
    const grants: IRFragment = {
      model: 'grants',
      types: { project: { relations: { manager: { allowed: ['user'], source: { kind: 'tuples', store: 't' } } }, permissions: {} }, invoice: { relations: {}, permissions: { read: { union: [{ computed: 'owner' }, { tupleToUserset: { tupleset: 'parent', computed: 'manager' } }] } } } },
      permissions: { 'invoice:read': { type: 'invoice', permit: 'read', source: { origin: 'test' } } },
    };
    const { ir, conflicts } = mergeFragments([...ormToIR({ classes: [Invoice] }), grants]);
    expect(conflicts).to.deep.equal([]);
    expect(validateIR(ir)).to.deep.equal([]);
    const i1 = { type: 'invoice', id: 'i1' };
    const data = new MemoryTupleSource(ir).setColumn('Invoice', 'author_id', i1, { type: 'user', id: 'ann' }).setColumn('Invoice', 'project_id', i1, { type: 'project', id: 'p1' }).add({ type: 'project', id: 'p1' }, 'manager', { type: 'user', id: 'max' });
    const ev = new IREvaluator(ir, data);
    for (const [who, truth] of [['ann', 'allow'], ['max', 'allow'], ['eve', 'deny']] as const) {
      expect((await ev.check({ principal: { type: 'user', id: who }, permission: 'invoice:read', resource: i1 })).truth, who).to.equal(truth);
    }
  });
});
