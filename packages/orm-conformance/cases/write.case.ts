import { Injectable } from '@spinajs/di';
import { Connection, InsertQueryBuilder, Model, ModelBase, Primary, ServerResponseMapper, ValueConverter, createQuery, extractDecoratorPropertyDescriptor } from '@spinajs/orm';
import type { IModelDescriptor } from '@spinajs/orm';

import { CONFORMANCE_CONNECTION, CfPost, CfTag, CfUser, defineCase } from '../src/index.js';
import { EMPTY } from './seeds.js';

/** 7 in the database, 't-7' on the model; run twice it gives 't-t-7'. */
@Injectable()
class TagNumberConverter extends ValueConverter {
  public toDB(value: unknown): unknown {
    return typeof value === 'string' ? Number(value.slice(2)) : value;
  }

  public fromDB(value: unknown): unknown {
    return `t-${String(value)}`;
  }
}

const tagNumber: PropertyDecorator = extractDecoratorPropertyDescriptor((model: IModelDescriptor, _target: unknown, property: string) => {
  model.Converters.set(property, { Class: TagNumberConverter });
});

/** `cf_tags` with a converter on the generated key. */
@Connection(CONFORMANCE_CONNECTION)
@Model('cf_tags')
class CfNumberedTag extends ModelBase {
  @Primary()
  @tagNumber
  public Id: string;

  public Name: string;
}

export const WRITE_CASES = [
  defineCase({
    name: 'insert-ids',
    seed: EMPTY,
    order: 'ordered',
    run: async () => {
      const created = await CfTag.create({ Name: 'created' });
      const inserted = new CfTag({ Name: 'inserted' });
      await inserted.insert();
      const saved = new CfTag({ Name: 'saved' });
      await saved.save();
      return [created.Id, inserted.Id, saved.Id];
    },
  }),
  defineCase({
    name: 'converted-key',
    seed: EMPTY,
    order: 'ordered',
    // the connection reports a generated key as stored, the model holds it converted once
    expected: { reported: [{ Id: 1 }], held: ['t-2', 't-3', 't-4'], read: ['t-1', 't-2', 't-3', 't-4'] },
    run: async ({ driver }) => {
      const { query } = createQuery(CfNumberedTag, InsertQueryBuilder);
      if (driver.supportedFeatures().insertReturning) query.returning(['Id']);
      const response: unknown = await query.values({ Name: 'built' });
      const reported = query.Container.resolve(ServerResponseMapper).insertedKeys(response, query);

      const [inserted, saved, given] = ['inserted', 'saved', 'given'].map((Name) => new CfNumberedTag({ Name }));
      await inserted.insert();
      await saved.save();
      await CfNumberedTag.insert(given);

      const read = await CfNumberedTag.query().orderBy('Id');
      return { reported, held: [inserted.Id, saved.Id, given.Id], read: read.map((tag) => tag.Id) };
    },
  }),
  defineCase({
    name: 'uow-graph',
    seed: EMPTY,
    order: 'ordered',
    run: async () => {
      const user = new CfUser({ Name: 'Graph', Active: true });
      user.Posts.add(new CfPost({ Title: 'g1', Views: 1 }));
      user.Posts.add(new CfPost({ Title: 'g2', Views: 2 }));
      await user.save();

      const read = await CfUser.query().where('Name', 'Graph').populate('Posts').firstOrFail();
      return { name: read.Name, posts: read.Posts.map((p) => p.Title).sort(), keys: user.Posts.map((p) => p.UserId === user.Id) };
    },
  }),
  defineCase({
    name: 'savepoint',
    seed: EMPTY,
    order: 'ordered',
    run: async ({ driver }) => {
      await driver.transaction(async () => {
        await CfTag.create({ Name: 'outer' });
        await driver
          .transaction(async () => {
            await CfTag.create({ Name: 'inner' });
            throw new Error('roll back the savepoint');
          })
          .catch(() => undefined);
      });
      return (await CfTag.all()).map((t) => t.Name);
    },
  }),
];
