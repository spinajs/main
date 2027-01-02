const FS = /^(node:)?fs(\/promises)?$/;
const isValue = (specifier) => specifier.importKind !== 'type';

/** `node:fs` works only on the local disk and passes by the tenant, read-only and quota providers. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      fs: "Read and write through a file provider: @FileSystem('name'), or getFs(name), from @spinajs/fs.",
      tmpdir: "Put a temporary file on the 'fs-temp' provider of @spinajs/fs: its tmppath() gives a unique name.",
    },
  },
  create: (context) => ({
    ImportDeclaration(node) {
      if (FS.test(node.source.value) && node.importKind !== 'type' && node.specifiers.some(isValue)) context.report({ node, messageId: 'fs' });
    },
    ImportExpression(node) {
      if (FS.test(node.source.value)) context.report({ node, messageId: 'fs' });
    },
    'ImportDeclaration[source.value=/^(node:)?os$/] > ImportSpecifier[imported.name="tmpdir"]': (node) => context.report({ node, messageId: 'tmpdir' }),
  }),
};

export const ignores = [
  // the providers
  'packages/{fs,fs-s3,fs-ftp,fs-onedrive}/src/**',
  'packages/tenancy/src/fs.ts',
  // developer tools: they work on a source tree
  'packages/{cli,compiler,compiler-api,codemods,create-spinajs,authz-convert,orm-cli,manifest,compliance,eslint-plugin-*}/src/**',
  'packages/*/src/{cli,compiler}/**',
  // run before a provider exists
  'packages/{configuration,reflection}/src/**',
  'packages/*/src/config/**',
  'packages/configuration-common/src/variables-node.ts',
  'packages/{intl,validation}/src/sources.ts',
  'packages/orm/src/migration-sources.ts',
  'packages/tracing/src/bootstrap.ts',
  'packages/util/src/compile-cache.ts',
  // no container
  'packages/authz-replay/src/unserved.ts',
  'packages/http-socket-client/src/node/**',
  'packages/usage/src/**',
  // read a path of the configuration once at start
  'packages/http/src/{server,middlewares/StaticFiles}.ts',
  'packages/http-swagger/src/{swagger-service,controllers/SwaggerController}.ts',
  'packages/orm-{mysql,pglite}/src/index.ts',
  // look for the source files of the code itself
  'packages/http/src/cache.ts',
  'packages/templates-puppeteer/src/index.ts',
  // bare template paths stay off the providers: packages/templates/CLAUDE.md
  'packages/templates/src/{interfaces,renderHelpers}.ts',
];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/configuration-http/src/uploads.ts': 1,
  'packages/http/src/response-methods/file.ts': 1,
  'packages/http/src/route-args/FromForm.ts': 1,
  'packages/queue-templates-pdf/src/render-worker.ts': 1,
  'packages/queue-templates-pdf/src/render.ts': 2,
  'packages/templates-xlsx/src/index.ts': 1,
  'packages/templates/src/io.ts': 1,
};
