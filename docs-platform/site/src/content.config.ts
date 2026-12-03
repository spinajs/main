import { docsSchema } from '@astrojs/starlight/schema';
import { defineCollection } from 'astro:content';
import { docMetaExtension } from './content/doc-meta.ts';
import { docsTreeLoader } from './content/loader.ts';

export const collections = {
  docs: defineCollection({ loader: docsTreeLoader(), schema: docsSchema({ extend: docMetaExtension }) }),
};
