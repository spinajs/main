import type { AstroIntegration } from 'astro';
import siteConfig from '../../astro.config.ts';

const partsPage: AstroIntegration = {
  name: 'parts-page',
  hooks: {
    'astro:config:setup': ({ injectRoute }) => {
      injectRoute({ pattern: '/parts', entrypoint: new URL('../fixtures/parts.astro', import.meta.url) });
    },
  },
};

/** The site plus one page that shows the parts of components/ui/. Only the preview build uses this file. */
export default { ...siteConfig, integrations: [...(siteConfig.integrations ?? []), partsPage] };
