import { z } from 'astro/zod';

export const docMetaSchema = z.object({ sourcePath: z.string(), rawUrl: z.string(), package: z.string() });

export type DocMeta = z.infer<typeof docMetaSchema>;

/** Optional in the collection schema: Starlight builds its own 404 entry without these fields. */
export const docMetaExtension = docMetaSchema.partial();

export function readDocMeta(data: unknown): DocMeta | undefined {
  const parsed = docMetaSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}
