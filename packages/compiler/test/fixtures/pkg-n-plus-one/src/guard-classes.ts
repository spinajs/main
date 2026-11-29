import { BelongsTo, HasMany, Model, ModelBase, Primary, Relation as OrmRelation, SingleRelation } from '@spinajs/orm';
import { Post, Tag, type User } from './models.js';

/** An application's own subclass that happens to be named like the orm class. */
export abstract class Relation<R extends ModelBase<R>, O extends ModelBase<O>> extends OrmRelation<R, O> {
  public firstRow(): R | undefined {
    return this[0];
  }
}

@Model('albums')
export class Album extends ModelBase<Album> {
  @Primary() public Id: number;
  @HasMany(Tag) public Photos: Relation<Tag, Album>;
  @BelongsTo('Tag') public Cover?: SingleRelation<Tag>;
}

export async function guardDescriptors(): Promise<unknown[]> {
  const posts = await Post.all();
  return posts.map((p) => [p.Tags.TargetModelDescriptor, p.Owner.TargetModelDescriptor]);
}

export async function guardOptionalRelation(): Promise<void> {
  const albums = await Album.all();
  for (const a of albums) a.Cover?.detach();
}

export async function guardTypedAsPopulated(owner: User, relation: 'Owner'): Promise<void> {
  const posts = await Post.all().populate(relation);
  for (const p of posts) p.Owner.attach(owner);
}

export async function guardInheritedMember(): Promise<void> {
  const albums = await Album.all();
  for (const a of albums) void a.Photos.update();
}

export async function readSubclassMember(): Promise<Array<Tag | undefined>> {
  const albums = await Album.all();
  return albums.map((a) => a.Photos.firstRow()); // expect ORM101
}
