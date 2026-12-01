import { Post, Tag } from './models.js';

export async function guardUpdate(): Promise<void> {
  const posts = await Post.all();
  for (const p of posts) {
    void p.Tags.update();
  }
}

export async function guardJunction(tag: Tag): Promise<unknown[]> {
  const posts = await Post.all();
  return posts.map((p) => p.Tags.junction(tag));
}

export async function readLength(): Promise<number> {
  let n = 0;
  const posts = await Post.all();
  for (const p of posts) {
    n += p.Tags.length; // expect ORM101
  }
  return n;
}

export async function readValue(): Promise<Array<string | undefined>> {
  const posts = await Post.all();
  return posts.map((p) => p.Owner.Value?.Name); // expect ORM101
}
