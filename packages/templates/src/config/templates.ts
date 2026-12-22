import { packageLibDirs } from '@spinajs/configuration';

const templates = {
  system: {
    dirs: {
      cli: [...packageLibDirs('@spinajs/templates', 'cli')],
    },
  },
  templates: {
    cache: {
      // How aggressively compiled templates are reused. Accepts:
      //   'cache'      - compile once, reuse forever.
      //   'revalidate' - stat() the source and recompile only when it changes.
      //   'always'     - recompile on every render.
      // Intentionally left unset: when no mode is configured the renderer falls
      // back to 'always' in development and 'cache' in production (see
      // TemplateRenderer.CacheMode). Shipping a concrete value here would defeat
      // that dev/prod fallback.
      // mode: 'cache',
    },
  },
};

export default templates;
