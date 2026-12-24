import { PACKAGE_KINDS } from '@docs-platform/model/index-groups';
import { PAGE_TEMPLATES } from '@docs-platform/model/page-template';
import type { PackageFacts } from '@docs-platform/model/package-facts';
import { z } from 'astro/zod';

const packageRefs = z.array(z.object({ folder: z.string(), name: z.string() }));

const packageFactsSchema = z.object({
  folder: z.string(),
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
  node: z.string().optional(),
  private: z.boolean(),
  dependsOn: packageRefs,
  usedBy: packageRefs,
  sourceUrl: z.string(),
  issuesUrl: z.string(),
}) satisfies z.ZodType<PackageFacts>;

export const docMetaSchema = z.object({
  sourcePath: z.string(),
  rawUrl: z.string(),
  package: z.string(),
  breadcrumb: z.array(z.object({ label: z.string(), url: z.string().optional() })),
  /** Not `template`: that is Starlight's own field. */
  pageTemplate: z.enum(PAGE_TEMPLATES),
  status: z.object({ status: z.enum(['experimental', 'deprecated', 'new']), since: z.string().optional() }).optional(),
  kind: z.enum(PACKAGE_KINDS).optional(),
  /** Only on the overview page of a package. */
  facts: packageFactsSchema.optional(),
});

export type DocMeta = z.infer<typeof docMetaSchema>;

/** Optional in the collection schema: Starlight builds its own 404 entry without these fields. */
export const docMetaExtension = docMetaSchema.partial();

export function readDocMeta(data: unknown): DocMeta | undefined {
  const parsed = docMetaSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}
