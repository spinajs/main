import './../src/bootstrap.js';
import '@spinajs/log';
import { ModelHydrator, ModelInputHydrator, OneToOneRelationHydrator, OneToOneRelationInputHydrator } from './../src/hydrators.js';
import type { ModelBase } from './../src/model.js';
import { Model1 } from './mocks/models/Model1.js';
import { Model4 } from './mocks/models/Model4.js';
import { Orm } from '../src/index.js';
import { ormApp, FakeServerResponseMapper } from './misc.js';
import { ServerResponseMapper } from '../src/interfaces.js';
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';

class RecordingRowHydrator extends ModelHydrator {
  public static seen: string[] = [];
  public hydrate(_target: ModelBase, values: Record<string, unknown>): void {
    RecordingRowHydrator.seen.push(...Object.keys(values));
  }
}

class RecordingInputHydrator extends ModelInputHydrator {
  public static seen: string[] = [];
  public fill(_target: ModelBase, values: Record<string, unknown>): void {
    RecordingInputHydrator.seen.push(...Object.keys(values));
  }
}

describe('ModelBase.fill() and hydrate()', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => {
        c.register(OneToOneRelationHydrator).as(ModelHydrator);
        c.register(OneToOneRelationInputHydrator).as(ModelInputHydrator);
        c.register(RecordingRowHydrator).as(ModelHydrator);
        c.register(RecordingInputHydrator).as(ModelInputHydrator);
        c.register(FakeServerResponseMapper).as(ServerResponseMapper);
      },
      resolve: [Orm], // populates model descriptors' Columns from table info
    }),
  );

  beforeEach(() => {
    RecordingRowHydrator.seen = [];
    RecordingInputHydrator.seen = [];
  });

  describe('DI routing', () => {
    it('fill() runs the ModelInputHydrator services, not the ModelHydrator ones', () => {
      new Model1().fill({ Bar: 'a' });

      expect(RecordingInputHydrator.seen).to.deep.equal(['Bar']);
      expect(RecordingRowHydrator.seen).to.deep.equal([]);
    });

    it('hydrate() runs the ModelHydrator services, not the ModelInputHydrator ones', () => {
      new Model1().hydrate({ Bar: 'a' });

      expect(RecordingRowHydrator.seen).to.deep.equal(['Bar']);
      expect(RecordingInputHydrator.seen).to.deep.equal([]);
    });
  });

  describe('fill() takes what the descriptor names', () => {
    it('assigns a column', () => {
      const m = new Model1();
      m.fill({ Bar: 'a' });

      expect(m.Bar).to.equal('a');
    });

    it('drops a key that is neither a column nor a relation', () => {
      const m = new Model1();
      m.fill({ Bar: 'a', Transient: 1 } as any);

      expect(Reflect.get(m, 'Transient')).to.be.undefined;
    });

    it('never writes a member of the model', () => {
      const m = new Model1();
      m.fill(JSON.parse('{"Bar":"a","__snapshot__":{},"_container":"x","update":"x","constructor":"x","__proto__":{"Bar":"p"},"PrimaryKeyValue":9,"IsDirty":true,"toJSON":"x"}'));

      expect(m.Bar).to.equal('a');
      expect(m.Snapshot).to.equal(null);
      expect(typeof m.update).to.equal('function');
      expect(typeof m.toJSON).to.equal('function');
      expect(m.constructor).to.equal(Model1);
      expect(Object.getPrototypeOf(m)).to.equal(Model1.prototype);
      // null, not 9: the fake table info gives Id a null default
      expect(m.PrimaryKeyValue).to.equal(null);
    });

    // the fake harness attaches an identity converter, so the test puts its own on the column
    it('converts a column value as hydrate() does', () => {
      const m = new Model1();
      const bar = m.ModelDescriptor!.Columns.find((c) => c.Name === 'Bar')!;
      const previous = bar.Converter;
      bar.Converter = { fromDB: (v: unknown) => `from db ${String(v)}`, toDB: (v: unknown) => v };
      try {
        m.fill({ Bar: 'a' });
      } finally {
        bar.Converter = previous;
      }

      expect(m.Bar).to.equal('from db a');
    });

    it('does not re-key a model the database has answered for', () => {
      const m = new Model1();
      m.Id = 7;
      m.takeSnapshot();

      m.fill({ Id: 12, Bar: 'moved' });

      expect(m.PrimaryKeyValue).to.equal(7);
      expect(m.Bar).to.equal('moved');
    });

    it('builds a belongs-to target through fill(), so the target drops undescribed keys too', () => {
      const m = new Model1();
      m.fill({ Owner: { Id: 3, Extra: 'x' } } as any);

      const owner = m.Owner.Value!;
      expect(owner).to.be.instanceOf(Model4);
      expect(owner.Id).to.equal(3);
      expect(Reflect.get(owner, 'Extra')).to.be.undefined;
    });
  });

  describe('hydrate() keeps a row as it is', () => {
    it('assigns a key that is not a column ( a join column, an alias )', () => {
      const m = new Model1();
      m.hydrate({ Bar: 'a', joined_Name: 'j' } as any);

      expect(Reflect.get(m, 'joined_Name')).to.equal('j');
    });
  });

  it('the constructor fills through fill(): an undescribed key is dropped', () => {
    const m = new Model1({ Bar: 'a', Transient: 1 } as any);

    expect(m.Bar).to.equal('a');
    expect(Reflect.get(m, 'Transient')).to.be.undefined;
  });
});
