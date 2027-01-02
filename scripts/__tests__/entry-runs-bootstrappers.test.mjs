import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { extractSamples } from '../doc-samples/extract.mjs';
import { rule as disposeBeforeExit } from '../lint-rules/dispose-before-exit.mjs';

const root = new URL('../../', import.meta.url);
const SAMPLES = ['docs/**/*.md', '.claude/skills/**/*.md', 'packages/*/README.md'];
const ENTRIES = ['packages/create-spinajs/templates/*/src/*.ts', 'packages/http-socket-example/src/*.ts'];

/** What broke a rule before this test existed. Take a repaired line out, never add one. */
const OLD_BREAKS = [
  'docs/configuration/09-replacing-the-configuration-service.md: entry-runs-bootstrappers',
  'docs/http-socket-example/03-configuration-source.md: entry-runs-bootstrappers',
  'docs/http-socket/01-socket-server.md: entry-runs-bootstrappers',
  'docs/queue-templates-pdf/06-custom-worker-entry.md: dispose-before-exit',
  'packages/http-socket-example/src/bundle.ts: dispose-before-exit',
  'packages/http-socket-example/src/server.ts: entry-runs-bootstrappers',
  'packages/http/README.md: entry-runs-bootstrappers',
];

/** Without the bootstrappers an app has no default file provider and no crash handlers, and nothing says so. */
const runsBootstrappers = {
  create: (context) => {
    const resolved = new Set();
    let boots = false;
    return {
      "CallExpression[callee.property.name='resolve'][arguments.0.type='Identifier']": (node) => resolved.add(node.arguments[0].name),
      "CallExpression[callee.property.name='bootstrap']": () => (boots = true),
      'Program:exit'(node) {
        const starts = resolved.has('Configuration') && (resolved.has('HttpServer') || resolved.has('SocketServer'));
        if (starts && !boots) context.report({ node, message: 'Call bootstrap() of each DI.resolve(Array.ofType(Bootstrapper)) before DI.resolve(Configuration).' });
      },
    };
  },
};

const linter = new Linter();
const config = {
  files: ['**/*.ts'],
  languageOptions: { parser: tseslint.parser },
  linterOptions: { noInlineConfig: true },
  plugins: { repo: { rules: { 'entry-runs-bootstrappers': runsBootstrappers, 'dispose-before-exit': disposeBeforeExit } } },
  rules: { 'repo/entry-runs-bootstrappers': 'error', 'repo/dispose-before-exit': 'error' },
};
// Parsing all samples takes 10 s; only these can break a rule.
const mayBreak = (code) => /\.resolve\((Http|Socket)Server\)|process\.(on|once)\(/.test(code);
const breaksOf = (code) => (mayBreak(code) ? linter.verify(code, config, 'entry.ts').map(({ ruleId, message }) => ruleId?.replace('repo/', '') ?? message) : []);

/** The ts blocks that could stand as a file: one without an import is a fragment. */
const samplesOf = (markdown) =>
  extractSamples(markdown.replace(/^([ \t]*```)ts(?=\s).*$/gm, '$1ts sample'))
    .map(({ body }) => body)
    .filter((body) => /^import /m.test(body));

const SERVER = "import { DI } from '@spinajs/di';\nawait DI.resolve(Configuration);\nconst server = await DI.resolve(HttpServer);";

test('reports an entry without bootstrappers and an exit without dispose', () => {
  const page = (body) => `# Page\n\n\`\`\`ts title="src/index.ts"\n${body}\n\`\`\`\n`;
  const breaks = (body) => samplesOf(page(body)).flatMap(breaksOf);

  assert.deepEqual(breaks(SERVER), ['entry-runs-bootstrappers']);
  assert.deepEqual(breaks(SERVER.replace('await', 'for (const b of DI.resolve(Array.ofType(Bootstrapper))) await b.bootstrap();\nawait')), []);
  assert.deepEqual(breaks(SERVER.replace(/^import.*\n/, '')), [], 'a fragment');
  assert.deepEqual(breaks("import { DI } from '@spinajs/di';\nprocess.on('SIGTERM', () => process.exit(0));"), ['dispose-before-exit']);
});

test('samples, templates and the example app start and stop an app in the documented way', () => {
  const read = (path) => readFileSync(new URL(path, root), 'utf8');
  const list = (globs) => globSync(globs, { cwd: root }).map((path) => path.replaceAll('\\', '/'));
  const files = [...list(SAMPLES).map((path) => [path, samplesOf(read(path))]), ...list(ENTRIES).map((path) => [path, [read(path)]])];

  assert.deepEqual(files.flatMap(([path, codes]) => codes.flatMap(breaksOf).map((name) => `${path}: ${name}`)).sort(), OLD_BREAKS);
});
