import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import sinon from 'sinon';
import { fsOneDriveProbe } from './support/probe.js';
import { GRAPH_ENDPOINT, PROBE_ENTRY, TOKEN, useFakeGraph } from './support/boot.js';

chai.use(chaiAsPromised);

const probe = (name = 'probe') => DI.resolve<fsOneDriveProbe>('__file_provider__', [name]);

describe('fsOneDrive Graph client', function () {
  this.timeout(15000);
  const graph = useFakeGraph();

  it('sends requests to graph_endpoint plus one API version', async () => {
    graph().addFile('a.txt', 'x');
    await (await probe()).graphGet('a.txt');
    expect(graph().graphRequests()[0].url.href).to.equal('https://graph.microsoft.com/v1.0/drives/drive-1/root:/a.txt:');
  });

  it('sends a bearer token requested for GRAPH_SCOPE', async () => {
    await (await probe()).graphGet('');
    expect(graph().graphRequests()[0].headers.get('Authorization')).to.equal(`Bearer ${TOKEN}`);
    expect(graph().scopes).to.deep.equal(['https://graph.microsoft.com/.default']);
  });

  it('lets a subclass override GRAPH_SCOPE', async () => {
    await (await probe('probe-usgov')).graphGet('');
    expect(graph().scopes).to.deep.equal(['https://graph.microsoft.us/.default']);
  });

  it('sends the token to a graph_endpoint outside the known Graph hosts', async () => {
    const config = await DI.resolve(Configuration);
    config.set('fs.onedrive.graph_endpoint', 'https://graph.contoso.test/');
    try {
      const custom = await DI.resolve(fsOneDriveProbe, [{ ...PROBE_ENTRY, name: 'probe-contoso' }]);
      await custom.graphGet('');
    } finally {
      config.set('fs.onedrive.graph_endpoint', GRAPH_ENDPOINT);
    }
    const request = graph().graphRequests()[0];
    expect(request.url.href).to.equal('https://graph.contoso.test/v1.0/drives/drive-1/root');
    expect(request.headers.get('Authorization')).to.equal(`Bearer ${TOKEN}`);
  });

  it('logs request URLs with debug to the logger, never to the console', async () => {
    const printed = sinon.stub(console, 'log');
    const logged = sinon.spy(await DI.resolve(Log, ['fs-onedrive']), 'debug');
    graph().addFile('a.txt', 'x');

    await (await probe()).graphGet('a.txt');
    expect(logged.callCount).to.equal(0);

    const verbose = await DI.resolve(fsOneDriveProbe, [{ ...PROBE_ENTRY, name: 'probe-debug', debug: true }]);
    await verbose.graphGet('a.txt');

    expect(printed.args).to.deep.equal([]);
    expect(logged.args).to.deep.equal([
      [{ provider: 'probe-debug', method: 'GET', url: 'https://graph.microsoft.com/v1.0/drives/drive-1/root:/a.txt:' }, 'Graph request of ${provider}: ${method} ${url}'],
    ]);
    expect(graph().graphRequests()[1].headers.get('Authorization')).to.equal(`Bearer ${TOKEN}`);
  });

  it('encodes every path segment, so # and ? stay in the name', async () => {
    const p = await probe();
    expect(p.item('')).to.equal('/drives/drive-1/root');
    expect(p.item('Invoices/2026/Invoice #12?.pdf')).to.equal('/drives/drive-1/root:/Invoices/2026/Invoice%20%2312%3F.pdf:');
  });

  it('refuses item paths without a drive', async () => {
    const noDrive = await DI.resolve(fsOneDriveProbe, [{ ...PROBE_ENTRY, name: 'probe-no-drive', drive: '' }]);
    expect(() => noDrive.item('a.txt')).to.throw(InvalidArgument);
  });
});
