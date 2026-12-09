import assert from 'node:assert/strict';
import { useTestApp } from '@spinajs/testing';
import { startServer, TestConfiguration } from './support/app.js';

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('todos', () => {
  const app = useTestApp({ configuration: TestConfiguration });
  let base: string;

  beforeEach(async () => {
    base = await startServer(app());
  });

  it('creates a todo and lists it', async () => {
    const created = await post(`${base}/todos`, { title: 'Write the first route' });
    assert.equal(created.status, 201);

    const list = await fetch(`${base}/todos`);
    assert.equal(list.status, 200);
    const todos = (await list.json()) as Array<{ id: number; title: string }>;
    assert.ok(todos.some((todo) => todo.title === 'Write the first route'));
  });

  it('refuses a todo without a title', async () => {
    const res = await post(`${base}/todos`, {});
    assert.equal(res.status, 400);
  });
});
