import 'mocha';
import { expect } from 'chai';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { analyzePackage } from '@spinajs/compiler';
import { SocketClient } from '@spinajs/http-socket-client';
import { mergeFragments } from '@spinajs/manifest';
import { generateClientFiles } from '../src/index.js';

const exampleRoot = fileURLToPath(new URL('../../http-socket-example', import.meta.url));

// A process of its own: the server resets the DI container and the configuration of the process it runs in.
const SERVER = `
  import { startNotesServer } from ${JSON.stringify(new URL('../../http-socket-example/lib/server.js', import.meta.url).href)};
  const { url, path } = await startNotesServer();
  process.send({ url, path });
`;

describe('generated socket contracts against the server of http-socket-example', function () {
  this.timeout(60000);

  let server: ChildProcess;
  let socket: SocketClient;
  let contract: string;

  before(async () => {
    const fragment = await analyzePackage({ tsconfig: `${exampleRoot}/tsconfig.build.json`, packageRoot: exampleRoot });
    const manifest = mergeFragments(fragment, [], { app: { name: 'http-socket-example', version: '0.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '' });
    const [client] = await generateClientFiles({ manifest });
    contract = client.contents.slice(client.contents.indexOf('export const notesContract'));

    server = spawn(process.execPath, ['--input-type=module', '-e', SERVER], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const [{ url, path }] = (await once(server, 'message')) as [{ url: string; path: string }];
    socket = new SocketClient({ url, path, auth: () => ({ token: 'alice-token' }) });
  });

  after(async () => {
    await socket?.close();
    server?.kill();
  });

  it('name every command as the server registers it', async () => {
    const names = [...contract.matchAll(/'(notes\.\w+)': \[/g)].map((m) => m[1]);
    expect(names).to.have.members(['notes.open', 'notes.snapshot', 'notes.edit']);

    expect(await socket.command('notes.open', { docId: 'doc-1' }, { whenOffline: 'wait' })).to.deep.include({ docId: 'doc-1', openedBy: 'alice' });
    expect(await socket.command('notes.edit', { docId: 'doc-1', entity: { id: 'doc-1-0', text: 'changed' } })).to.deep.equal({ version: 2 });
    const first = await socket.stream('notes.snapshot', { docId: 'doc-1' }).next();
    expect(first.value).to.deep.include({ kind: 'begin', docId: 'doc-1' });
  });
});
