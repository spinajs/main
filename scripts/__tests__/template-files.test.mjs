import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const packageOf = { '.pug': 'templates-pug', '.mjml': 'template-mjml', '.handlebars': 'templates-handlebars' };
/** The engine at the version its package renders with. */
const engine = (extension, name) => createRequire(new URL(`packages/${packageOf[extension]}/package.json`, root))(name);
const pug = engine('.pug', 'pug');
const handlebars = engine('.handlebars', 'handlebars');
const mjml = engine('.mjml', 'mjml');

/** What broke a check before this test existed. Take a repaired line out, never add one. */
const OLD_BREAKS = [
  'packages/users/src/templates/user-change-password-template.pug: no source file names it',
  'packages/users: names a .pug template, but no dependency brings @spinajs/templates-pug',
];

const ENGINES = {
  '.pug': (path, text, unescaped) => {
    const postLex = (tokens) => {
      // `- code` is unescaped as well, but prints nothing
      for (const { type, mustEscape, buffer, loc } of tokens) if (type === '&attributes' || (mustEscape === false && (type !== 'code' || buffer))) unescaped(loc.start.line);
      return tokens;
    };
    pug.compile(text, { filename: path, plugins: [{ postLex }] });
  },
  '.handlebars': (_path, text, unescaped) => {
    const visitor = new handlebars.Visitor();
    visitor.MustacheStatement = ({ escaped, loc }) => escaped || unescaped(loc.start.line);
    visitor.accept(handlebars.parse(text));
  },
  // MjmlRenderer fills the values in with Handlebars first. Without them both branches of an {{#if}} are checked.
  '.mjml': async (path, text, unescaped) => {
    ENGINES['.handlebars'](path, text, unescaped);
    await mjml(text.replace(/\s[\w-]+="[^"]*\{\{[^"]*"|\{\{[^}]*\}+/g, ''), { validationLevel: 'strict', filePath: path });
  },
};

async function faultsOf(file, text) {
  const faults = [];
  const unescaped = (line) => faults.push(`${file}:${line}: prints a value unescaped`);
  try {
    await ENGINES[extname(file)](fileURLToPath(new URL(file, root)), text, unescaped);
  } catch (error) {
    faults.push(`${file}: does not compile: ${error.message}`);
  }
  return faults;
}

const namesIn = (text) => [...text.matchAll(/([\w.-]+\.(?:pug|mjml|handlebars))(?=['"`]|\s*$)/gm)].map(([, name]) => name);

const list = (glob) => globSync(glob, { cwd: root }).map((path) => path.replaceAll('\\', '/'));
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('reports unescaped output, broken syntax and a missing include', async () => {
  const faults = async (file, text) => (await faultsOf(file, text)).map((fault) => fault.replace(`${file}:`, '').split('\n')[0].trim());
  const PUG = 'packages/http/src/views/responses/ok.pug';
  const HBS = 'mail.handlebars';
  const MJML = 'packages/email/src/templates/authn/code.mjml';
  const body = (content) => `<mjml><mj-body><mj-section><mj-column>${content}</mj-column></mj-section></mj-body></mjml>`;

  assert.deepEqual(await faults(PUG, 'each item in items\n  - const url = item.url\n  a(href=url title="x")= item.name\n  p #{ __("All ok") }'), []);
  assert.deepEqual(await faults(PUG, 'p !{ name }\np!= name\na(href!=url)\na&attributes(extra)'), [1, 2, 3, 4].map((line) => `${line}: prints a value unescaped`));
  assert.match((await faults(PUG, 'a(href=url'))[0], /^does not compile/);
  assert.match((await faults(PUG, 'include ./head.pug'))[0], /^does not compile: ENOENT/);

  assert.deepEqual(await faults(HBS, '{{#if name}}<p>{{__ "Hello %s" name}}</p>{{/if}}'), []);
  assert.deepEqual(await faults(HBS, '{{#if name}}\n{{{name}}}\n{{/if}}\n{{&name}}'), ['2: prints a value unescaped', '4: prints a value unescaped']);
  assert.match((await faults(HBS, '{{#if name}}'))[0], /^does not compile: Parse error/);

  assert.deepEqual(await faults(MJML, body('<mj-button href="{{ActionUrl}}" color="{{color}}">{{#if Name}}{{Name}}{{else}}Open{{/if}}</mj-button>')), []);
  assert.deepEqual(await faults(MJML, body('<mj-text>{{{Name}}}</mj-text>')), ['1: prints a value unescaped']);
  assert.match((await faultsOf(MJML, body('{{#if Name}}<mj-text>a</mj-text>{{else}}<mj-txt>b</mj-txt>{{/if}}')))[0], /Element mj-txt doesn't exist/);
  assert.match((await faultsOf(MJML, body('<mj-include path="./footer.mjml" />')))[0], /mj-include fails to read file : .\/footer.mjml/);
});

test('reads the names of templates in code and in includes', () => {
  assert.deepEqual(namesIn("mail('./created.pug', 'Hi'); // see other.pug for more\nget Extension() { return '.pug'; }"), ['created.pug']);
  assert.deepEqual(namesIn('include ./head.pug\n<mj-include path="./footer.mjml" />'), ['head.pug', 'footer.mjml']);
});

test('every shipped template compiles, escapes its values, is used and has its engine installed', async () => {
  const templates = list('packages/*/src/**/*.{pug,mjml,handlebars}');
  const texts = new Map(templates.map((path) => [path, read(path)]));
  const faults = (await Promise.all(templates.map((path) => faultsOf(path, texts.get(path))))).flat();

  const inCode = list('packages/*/src/**/*.ts').flatMap((path) => namesIn(read(path)).map((name) => ({ folder: path.split('/', 2).join('/'), name })));
  const used = new Set([...inCode.map(({ name }) => name), ...[...texts.values()].flatMap(namesIn)]);
  faults.push(...templates.filter((path) => !used.has(basename(path))).map((path) => `${path}: no source file names it`));

  const packages = new Map(list('packages/*/package.json').map((path) => [JSON.parse(read(path)).name, { folder: path.replace('/package.json', ''), needs: Object.keys(JSON.parse(read(path)).dependencies ?? {}) }]));
  const installedWith = (name, seen = new Set()) => {
    if (packages.has(name) && !seen.has(name)) {
      seen.add(name);
      for (const needed of packages.get(name).needs) installedWith(needed, seen);
    }
    return seen;
  };
  for (const [name, { folder }] of packages) {
    const installed = [...installedWith(name)].map((each) => packages.get(each).folder);
    const extensions = new Set(inCode.filter((each) => each.folder === folder).map((each) => extname(each.name)));
    for (const extension of extensions) {
      const renderer = `packages/${packageOf[extension]}`;
      if (!installed.includes(renderer)) faults.push(`${folder}: names a ${extension} template, but no dependency brings ${JSON.parse(read(`${renderer}/package.json`)).name}`);
    }
  }

  assert.deepEqual(faults.sort(), OLD_BREAKS);
});
