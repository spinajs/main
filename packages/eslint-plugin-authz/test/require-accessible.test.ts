import { fileURLToPath } from 'node:url';
import { RuleTester } from '@typescript-eslint/rule-tester';
import { expect } from 'chai';

import { requireAccessible } from '../src/rules/require-accessible.js';

const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url));

// RuleTester finds mocha's describe/it as globals; only the teardown hook has another name.
RuleTester.afterAll = after;

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { project: './tsconfig.json', tsconfigRootDir: fixtures } },
});

const imports = "import { SYSTEM, Note, SubTask, Task, authz, models, runAs } from './models';\n";
const code = (body: string) => `${imports}export async function run(id: number): Promise<unknown> {\n${body}\n}\n`;

ruleTester.run('require-accessible', requireAccessible, {
  valid: [
    code("return Task.where('a', 1).accessible('Task:read').first();"),
    code("return await Task.where('a', 1).accessible('Task:read');"),
    code("return Task.query().unscoped('nightly export').all();"),
    code("return runAs(SYSTEM, 'job', async () => Task.where('a', 1).first());"),
    code("return authz().runAs(SYSTEM, 'job', async function () { return Task.findOrFail([1, 2]); });"),
    code("return Note.where('a', 1).first();"),
    code('return await Note.findOrFail([1, 2]);'),
    code("const q = Task.where('a', 1);\nreturn q;"),
    code('return Task.create({ id: 1 });'),
    code('return Task.destroy(1);'),
    code('return models.Note.query().first();'),
    // single-object loads by primary key (overview decision 11)
    code('return Task.get(id);'),
    code('return await Task.findOrFail([id]);'),
    code("return Task.where('id', id).first();"),
    code("return await Task.where('id', id);"),
    code("return SubTask.where('id', id).firstOrFail();"),
    code("return Task.where('id', id).stream();"),
    // the four executing members below are scoped, or the promise is not a query builder
    code("for await (const row of Task.where('a', 1).accessible('Task:read').stream()) return row;\nreturn undefined;"),
    code("return Task.where('a', 1).unscoped('nightly export').paginate(1);"),
    code("return Task.all().accessible('Task:read').catch(() => []);"),
    code("return Task.query().accessible('Task:read').finally(() => undefined);"),
    code('return Task.get(id).catch(() => undefined);'),
    code('return Task.create({ id: 1 }).finally(() => undefined);'),
    code('return Promise.resolve([]).catch(() => []);'),
  ],
  invalid: [
    { code: code("return Task.where('a', 1).first();"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return Task.where('a', 1).populate('owner').take(5).all();"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.all()' } }] },
    { code: code('return await Task.query();'), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: 'await' } }] },
    { code: code('return await Task.all();'), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: 'await' } }] },
    { code: code("return Task.where('a', 1).then((rows) => rows);"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.then()' } }] },
    { code: code("return Task.where('a', 1).first().then(() => Task.where('a', 1).accessible('Task:read'));"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return Task.where('id', id).where('a', 1).first();"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return Task.where('id', [1, 2]).first();"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return Note.where('id', id).first();"), options: [{ resources: ['Note'] }], errors: [{ messageId: 'unscopedQuery', data: { model: 'Note', call: '.first()' } }] },
    { code: code('return Task.findOrFail([1, 2]);'), errors: [{ messageId: 'unscopedShortcut', data: { model: 'Task', call: 'findOrFail' } }] },
    { code: code('return Task.count();'), errors: [{ messageId: 'unscopedShortcut', data: { model: 'Task', call: 'count' } }] },
    { code: code("return SubTask.where('a', 1).first();"), errors: [{ messageId: 'unscopedQuery', data: { model: 'SubTask', call: '.first()' } }] },
    { code: code('return models.Task.query().first();'), errors: [{ messageId: 'unscopedQuery', data: { model: 'models.Task', call: '.first()' } }] },
    {
      code: "import { Task as T } from './models';\nexport async function run(): Promise<unknown> {\nreturn T.where('a', 1).first();\n}\n",
      errors: [{ messageId: 'unscopedQuery', data: { model: 'T', call: '.first()' } }],
    },
    { code: code("return [1].map(async () => Task.where('a', 1).first());"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return Note.where('a', 1).first();"), options: [{ resources: ['Note'] }], errors: [{ messageId: 'unscopedQuery', data: { model: 'Note', call: '.first()' } }] },
    // G11: a runAs of another principal still reads only what that principal may
    { code: code("const user = { type: 'user', id: '7' };\nreturn runAs(user, 'job', async () => Task.where('a', 1).first());"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.first()' } }] },
    { code: code("return authz().runAs({ type: 'user', id: '7' }, 'job', async () => Task.count());"), errors: [{ messageId: 'unscopedShortcut', data: { model: 'Task', call: 'count' } }] },
    // stream(), paginate(), catch() and finally() run the query as first() does
    { code: code("for await (const row of Task.where('a', 1).stream()) return row;\nreturn undefined;"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.stream()' } }] },
    { code: code("return Task.where('a', 1).paginate(1);"), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.paginate()' } }] },
    { code: code('return Task.all().catch(() => []);'), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.catch()' } }] },
    { code: code('return Task.query().finally(() => undefined);'), errors: [{ messageId: 'unscopedQuery', data: { model: 'Task', call: '.finally()' } }] },
  ],
});

describe('require-accessible options', () => {
  it('takes resources and nothing else', () => {
    expect(requireAccessible.defaultOptions).to.deep.equal([{ resources: [] }]);
    expect(requireAccessible.meta.schema).to.deep.equal([
      { type: 'object', properties: { resources: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true } }, additionalProperties: false },
    ]);
  });
});
