import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { useTestApp } from '@spinajs/testing';
import { activate, create } from '@spinajs/users';
import { startServer, TestConfiguration } from './support/app.js';

// With PostgreSQL or MySQL the suites share the app's database, so every run needs users of its own.
const PASSWORD = randomUUID();
const unique = (login: string): string => `${login}-${randomUUID().slice(0, 8)}`;

async function addUser(login: string, roles: string[]): Promise<void> {
  await create({ Email: `${login}@example.com`, Login: login, Password: PASSWORD }, roles);
  await activate(login);
}

async function signIn(base: string, login: string): Promise<string> {
  const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, password: PASSWORD }) });
  assert.equal(res.status, 200);
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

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

  it('lets a member sign in, create a todo and list it', async () => {
    const login = unique('ada');
    await addUser(login, ['member']);
    const cookie = await signIn(base, login);
    const title = `Ship it ${login}`;

    // The CSRF guard lets an unsafe request that carries the session cookie through only from the app's own origin.
    const created = await fetch(`${base}/todos`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: base }, body: JSON.stringify({ title }) });
    assert.equal(created.status, 201);

    const list = await fetch(`${base}/todos`, { headers: { cookie } });
    assert.equal(list.status, 200);
    const todos = (await list.json()) as Array<{ title: string }>;
    assert.ok(todos.some((todo) => todo.title === title));
  });

  it('refuses the list to a signed-in user without the member role', async () => {
    const login = unique('bob');
    await addUser(login, []);
    const cookie = await signIn(base, login);

    const res = await fetch(`${base}/todos`, { headers: { cookie } });
    assert.equal(res.status, 403);
  });
});
