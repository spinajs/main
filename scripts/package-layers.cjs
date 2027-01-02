const { existsSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const PACKAGES = join(__dirname, '../packages');

/** Lowest first: a package imports its own layer and the layers before it. A package matches exactly one line. */
const LAYERS = {
  // for browsers, build tools and the container itself
  foundation: /^(exceptions|util|manifest|principal|usage|http-socket-common)$/,
  // the container and the contracts every package shares
  kernel: /^(di|log-common|configuration-common|telemetry-common|internal-logger)$/,
  // build tools and clients: an application runs without them
  tools: /^(asyncapi|openapi|compiler|compiler-api|codemods|create-spinajs|eslint-plugin-.+|client|http-socket-client)$/,
  // services without storage, transport or sign-in
  base: /^(configuration|reflection|validation|hooks|message-bus|tracing|threading|redis|dynamodb|replay)$/,
  // storage, transport and background work
  core: /^(log|cli|fs|cache|orm|orm-sql|orm-threading|orm-cli|durable|queue|scheduler|workflow|idempotency|idempotency-scheduler|templates|email|intl|intl-orm|configuration-db-source|http|http-socket|electron)$/,
  // sign-in and permissions
  security: /^(authn|authz)(?!-(testing|replay)$)(-.+)?$/,
  // one vendor, one wire format, or the routes of one core package
  adapter: /^(configuration-(aws-secretmanager-protocol|fs-protocol|http)|orm-(http|mssql|mysql|pglite|postgres|sqlite)|(cache|email|fs|log|queue|scheduler|session-provider|telemetry|templates?|workflow)-(?!common$|verification).+|intl-http|http-bot|http-lazy-file-uploader|http-swagger|telemetry)$/,
  // product features
  feature: /^((audit|users|teams|tenancy|privacy|custom-fields|email-verification|upload)(-.+)?|orm-history|authz-replay|replay-orm|compliance)$/,
  // what an application or a test starts: nothing imports it
  harness: /^(testing|testing-orm|simulation|orm-conformance|tracing-e2e|http-socket-example|authn-testing|authz-testing)$/,
};

/** Adapters that are no choice between vendors, so another package may build on them. */
const SHARED_ADAPTER = /(-http|^telemetry|^http-swagger|^http-bot|^http-lazy-file-uploader|^queue-http-progress|^cache-orm)$/;

/** Imports from before the layers existed: file, then the package it may still import. Take a repaired one out, never add one. */
const OLD_IMPORTS = {
  'packages/configuration-db-source/src/bootstrap.ts': ['authz'],
  'packages/electron/src/ipc-bridge.ts': ['authz'],
  'packages/email/src/index.ts': ['template-mjml'],
  'packages/http/src/server.ts': ['templates-pug'],
  'packages/http-socket/src/access-contributor.ts': ['authz'],
  'packages/http-socket/src/access-push.ts': ['authz'],
  'packages/http-socket/src/access.ts': ['authz'],
  'packages/http-socket/src/authn-source.ts': ['authn', 'authz'],
  'packages/http-socket/src/connection-context.ts': ['authz'],
  'packages/http-socket/src/connection.ts': ['authz'],
  'packages/http-socket/src/errors.ts': ['authz'],
  'packages/http-socket/src/interfaces.ts': ['authz'],
  'packages/http-socket/src/policies.ts': ['authz'],
  'packages/http-socket/src/principal-guard.ts': ['authz'],
  'packages/http-socket/src/server.ts': ['authn', 'authz'],
  'packages/http-socket/src/stages/access-fields.ts': ['authz'],
  'packages/http-socket/src/stages/ordering.ts': ['authz'],
};

/** The layer of a package folder. A new package that fits no layer stops `npm run deps`. */
function layerOf(folder) {
  const found = Object.keys(LAYERS).filter((name) => LAYERS[name].test(folder));
  if (found.length !== 1) throw new Error(`packages/${folder} is in ${found.length === 0 ? 'no layer' : found.join(' and ')}: place it in scripts/package-layers.cjs`);
  return found[0];
}

function layerRules() {
  const folders = readdirSync(PACKAGES).filter((folder) => existsSync(join(PACKAGES, folder, 'package.json')));
  const order = Object.keys(LAYERS);
  const members = Map.groupBy(folders, layerOf);
  const anyOf = (names) => `^packages/(${names.join('|')})/`;
  const above = (layer) => order.slice(order.indexOf(layer) + 1).flatMap((name) => members.get(name));
  const vendors = members.get('adapter').filter((folder) => !SHARED_ADAPTER.test(folder));
  const oldFiles = Object.keys(OLD_IMPORTS).map((file) => `^${file.replace('.ts', '[.]ts')}$`);

  const layers = order.slice(0, -1).map((layer) => ({
    name: `layer-${layer}`,
    severity: 'error',
    comment: `A ${layer} package imports only its own layer and the ones under it (scripts/package-layers.cjs). Import the contract, or let the package above register the implementation.`,
    from: { path: `${anyOf(members.get(layer))}src/`, pathNot: oldFiles },
    to: { path: anyOf(above(layer)) },
  }));
  const oldImports = Object.entries(OLD_IMPORTS).map(([file, allowed], i) => ({
    name: 'layer-old-import',
    severity: 'error',
    comment: `This file may still import ${allowed.join(' and ')} from a layer above it, and nothing else.`,
    from: { path: oldFiles[i] },
    to: { path: anyOf(above(layerOf(file.split('/')[1]))), pathNot: anyOf(allowed) },
  }));
  const vendorByApp = {
    name: 'vendor-chosen-by-app',
    severity: 'error',
    comment: 'The application installs a database engine, a vendor or a renderer. A package imports the contract it implements.',
    from: { path: '^packages/[^/]+/src/', pathNot: [`${anyOf([...vendors, ...members.get('harness')])}src/`, ...oldFiles] },
    to: { path: anyOf(vendors) },
  };
  return [...layers, ...oldImports, vendorByApp];
}

module.exports = { OLD_IMPORTS, layerOf, layerRules };
