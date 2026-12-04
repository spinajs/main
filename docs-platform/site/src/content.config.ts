import { docsSchema } from '@astrojs/starlight/schema';
import { z } from 'astro/zod';
import { defineCollection } from 'astro:content';
import { docMetaExtension } from './content/doc-meta.ts';
import { docsTreeLoader, rawDocsLoader } from './content/loader.ts';

export const collections = {
  docs: defineCollection({ loader: docsTreeLoader(), schema: docsSchema({ extend: docMetaExtension }) }),
  raw: defineCollection({ loader: rawDocsLoader(), schema: z.object({}) }),
};
