import { expect } from 'chai';
import 'mocha';

import { GraphClient } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';
const SITE = 'contoso.sharepoint.com,a,b';

describe('msgraph: GraphLists', () => {
  it('reads items with their fields, paged, with Sites.Read.All', async () => {
    const items = `${BASE}/sites/${encodeURIComponent(SITE)}/lists/l1/items`;
    const t = new FakeGraphTransport().on('GET', items, (req) => (req.url.includes('skiptoken') ? { json: { value: [{ id: '2', fields: { Title: 'B' } }] } } : { json: { value: [{ id: '1', fields: { Title: 'A' } }], '@odata.nextLink': `${items}?$expand=fields&$skiptoken=2` } }));
    const tokens = new FakeGraphTokenSource();
    const lists = new GraphClient({ transport: t, tokens }).lists;
    const page = await lists.items(SITE, 'l1', { top: 20 });
    expect(page.items).to.deep.eq([{ id: '1', fields: { Title: 'A' } }]);
    expect(t.requests[0].url).to.contain('%24expand=fields').and.contain('%24top=20');
    expect((await lists.items(SITE, 'l1', { next: page.next ?? undefined })).items[0].id).to.eq('2');
    expect(tokens.asked).to.deep.eq([['Sites.Read.All'], ['Sites.Read.All']]);
  });

  it('refuses a next link of another list, another site or another collection', async () => {
    const t = new FakeGraphTransport();
    const lists = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).lists;
    const site = `${BASE}/sites/${encodeURIComponent(SITE)}`;
    for (const next of [`${site}/lists/l2/items?$skiptoken=2`, `${BASE}/sites/other.sharepoint.com,a,b/lists/l1/items?$skiptoken=2`, `${site}/lists`, `${BASE}/me/drive/root/children`]) {
      let err: unknown;
      try {
        await lists.items(SITE, 'l1', { next });
      } catch (e) {
        err = e;
      }
      expect((err as Error).name).to.eq('InvalidArgument');
    }
    expect(t.requests).to.have.length(0);
  });

  it('adds an item with Sites.ReadWrite.All', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/sites/${encodeURIComponent(SITE)}/lists/l1/items`, () => ({ status: 201, json: { id: '9', fields: { Title: 'New' } } }));
    const tokens = new FakeGraphTokenSource();
    expect((await new GraphClient({ transport: t, tokens }).lists.addItem(SITE, 'l1', { Title: 'New' })).id).to.eq('9');
    expect(t.jsonOf(0)).to.deep.eq({ fields: { Title: 'New' } });
    expect(tokens.asked).to.deep.eq([['Sites.ReadWrite.All']]);
  });

  it('refuses ids that are not Graph ids', async () => {
    const lists = new GraphClient({ transport: new FakeGraphTransport(), tokens: new FakeGraphTokenSource() }).lists;
    let err: unknown;
    try {
      await lists.items('../x', 'l1');
    } catch (e) {
      err = e;
    }
    expect((err as Error).name).to.eq('InvalidArgument');
  });
});

describe('msgraph: GraphLists site ids', () => {
  it('takes the documented form of a site id and refuses every other Graph id', async () => {
    const id = 'contoso.sharepoint.com,2C712604-1370-44E7-A1F5-426573FDA80A,2D2244C3-251A-49EA-93A8-39E1C3A060FE';
    const t = new FakeGraphTransport().on('GET', `${BASE}/sites/${encodeURIComponent(id)}/lists/l1/items`, () => ({ json: { value: [] } }));
    const lists = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).lists;
    expect(await lists.items(id, 'l1')).to.deep.eq({ items: [], next: null });

    for (const site of ['', '..', 'root', 'contoso.sharepoint.com', 'contoso.sharepoint.com:', 'contoso.sharepoint.com:,a,b', 'contoso.sharepoint.com,a', 'contoso.sharepoint.com,a,..', 'contoso.sharepoint.com,a,b,c', `contoso.${'a'.repeat(250)},a,b`]) {
      for (const work of [lists.items(site, 'l1'), lists.addItem(site, 'l1', {})]) {
        const err = await work.then(
          () => null,
          (e: unknown) => e,
        );
        expect((err as Error | null)?.name, site).to.eq('InvalidArgument');
      }
    }
    expect(t.requests).to.have.length(1);
  });

  it('refuses a list id that would leave the list', async () => {
    const t = new FakeGraphTransport();
    const lists = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).lists;
    for (const list of ['..', 'l1/items/2', 'l1?x=1']) {
      const err = await lists.addItem(SITE, list, {}).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as Error | null)?.name, list).to.eq('InvalidArgument');
    }
    expect(t.requests).to.have.length(0);
  });
});
