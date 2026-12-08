import assert from 'node:assert/strict';
import { useTestApp } from '@spinajs/testing';
import { startServer, TestConfiguration } from './support/app.js';

describe('todos', () => {
  const app = useTestApp({ configuration: TestConfiguration });
  let base: string;

  beforeEach(async () => {
    base = await startServer(app());
  });

  it('refuses the list to an anonymous caller', async () => {
    const res = await fetch(`${base}/todos`);
    assert.equal(res.status, 401);
  });

  it('refuses to create a todo for an anonymous caller', async () => {
    const res = await fetch(`${base}/todos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x' }) });
    assert.equal(res.status, 401);
  });
});
