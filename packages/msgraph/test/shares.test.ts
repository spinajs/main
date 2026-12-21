import { expect } from 'chai';
import 'mocha';
import { inspect } from 'node:util';

import { GraphClient, GraphError, encodeSharingUrl } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';
const SITE_ID = 'contoso.sharepoint.com,2c7d5a1e-0000-4000-8000-000000000001,9b1c0e2d-0000-4000-8000-000000000002';

function setup() {
  const t = new FakeGraphTransport();
  const tokens = new FakeGraphTokenSource();
  return { t, tokens, shares: new GraphClient({ transport: t, tokens, sleep: async () => undefined }).shares };
}

describe('msgraph: GraphShares', () => {
  it('encodes a sharing URL as u! + unpadded base64url', () => {
    const url = 'https://onedrive.live.com/redir?resid=1231244193912!12&authKey=1201919!12921!1';
    expect(encodeSharingUrl(url)).to.eq(`u!${Buffer.from(url).toString('base64url')}`);
    expect(encodeSharingUrl(url)).not.to.match(/[=+/]/);
  });

  it('resolves a file sharing link through the shares API with redeemSharingLinkIfNecessary', async () => {
    const s = setup();
    const url = 'https://contoso.sharepoint.com/:x:/s/Finance/EbXyz123?e=abc';
    s.t.on('GET', `${BASE}/shares/${encodeSharingUrl(url)}/driveItem`, () => ({ json: { id: 'i1', name: 'Budget.xlsx', parentReference: { driveId: 'b!d1' } } }));
    expect(await s.shares.resolve(url)).to.deep.eq({ kind: 'driveItem', driveId: 'b!d1', item: { id: 'i1', name: 'Budget.xlsx', parentReference: { driveId: 'b!d1' } } });
    expect(s.t.requests[0].headers.prefer).to.eq('redeemSharingLinkIfNecessary');
    expect(s.tokens.asked[0]).to.deep.eq(['Files.ReadWrite']);
  });

  it('resolves a list sharing link to the list', async () => {
    const s = setup();
    const url = 'https://contoso.sharepoint.com/:l:/s/Sales/FkAbc?e=1';
    s.t.on('GET', `${BASE}/shares/${encodeSharingUrl(url)}/list`, () => ({ json: { id: 'l1', name: 'Leads', parentReference: { siteId: SITE_ID } } }));
    expect(await s.shares.resolve(url)).to.deep.eq({ kind: 'list', siteId: SITE_ID, listId: 'l1', name: 'Leads' });
  });

  it('resolves a site list URL by host and path, then the list by its URL name', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', `${BASE}/sites/${encodeURIComponent(SITE_ID)}/lists/Customer%20Leads`, () => ({ json: { id: 'l2', name: 'Customer Leads', webUrl: 'https://contoso.sharepoint.com/sites/Sales/Lists/Customer%20Leads' } }));
    expect(await s.shares.resolve('https://contoso.sharepoint.com/sites/Sales/Lists/Customer%20Leads/AllItems.aspx')).to.deep.eq({ kind: 'list', siteId: SITE_ID, listId: 'l2', name: 'Customer Leads', webUrl: 'https://contoso.sharepoint.com/sites/Sales/Lists/Customer%20Leads' });
    expect(s.tokens.asked.every((a) => a[0] === 'Sites.Read.All')).to.eq(true);
  });

  it('resolves a personal (OneDrive) site list URL the same way', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso-my.sharepoint.com:/personal/jan_contoso_com`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', `${BASE}/sites/${encodeURIComponent(SITE_ID)}/lists/Tasks`, () => ({ json: { id: 'l3', name: 'Tasks', webUrl: 'https://contoso-my.sharepoint.com/personal/jan_contoso_com/Lists/Tasks' } }));
    expect((await s.shares.resolve('https://contoso-my.sharepoint.com/personal/jan_contoso_com/Lists/Tasks/AllItems.aspx')).kind).to.eq('list');
  });

  it('falls back to matching the list webUrl when the URL name is not the title', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/teams/Ops`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', `${BASE}/sites/${encodeURIComponent(SITE_ID)}/lists`, () => ({ json: { value: [{ id: 'l4', name: 'Incident Log', webUrl: 'https://contoso.sharepoint.com/teams/Ops/Lists/IncidentLog' }] } }));
    expect(await s.shares.resolve('https://contoso.sharepoint.com/teams/Ops/Lists/IncidentLog/AllItems.aspx')).to.deep.eq({ kind: 'list', siteId: SITE_ID, listId: 'l4', name: 'Incident Log', webUrl: 'https://contoso.sharepoint.com/teams/Ops/Lists/IncidentLog' });
  });

  it('refuses non-https URLs, URLs over 2048 characters and non-URLs before calling Graph', async () => {
    const s = setup();
    for (const url of ['http://contoso.sharepoint.com/sites/x', `https://contoso.sharepoint.com/sites/${'a'.repeat(2048)}`, 'not a url']) {
      let err: unknown;
      try {
        await s.shares.resolve(url);
      } catch (e) {
        err = e;
      }
      expect((err as Error).name).to.eq('InvalidArgument');
    }
    expect(s.t.requests).to.have.length(0);
  });
});

describe('msgraph: GraphShares refuses or re-checks what would resolve to another resource', () => {
  const LISTS = `${BASE}/sites/${encodeURIComponent(SITE_ID)}/lists`;
  const SALES = 'https://contoso.sharepoint.com/sites/Sales';

  async function refusal(work: Promise<unknown>): Promise<string> {
    try {
      await work;
    } catch (err) {
      return (err as Error).name;
    }
    return 'nothing thrown';
  }

  it('resolves the address of a site, its pages and its home page to the site', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    for (const url of [SALES, `${SALES}/`, `${SALES}/SitePages/Home.aspx`, `${SALES}/sitepages/Forms/ByAuthor.aspx`, `${SALES}/default.aspx`, 'https://contoso.sharepoint.com/Sites/Sales/Default.aspx?web=1']) expect(await s.shares.resolve(url), url).to.deep.eq({ kind: 'site', siteId: SITE_ID });
  });

  it('takes the list at the URL, not another list whose title is the URL name, and reads every page for it', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', `${LISTS}/Leads`, () => ({ json: { id: 'other', name: 'Leads2', webUrl: `${SALES}/Lists/Leads2` } }));
    s.t.on('GET', LISTS, (req) => (req.url.includes('skiptoken') ? { json: { value: [{ id: 'l5', name: 'Leads', webUrl: `${SALES}/lists/leads/AllItems.aspx` }] } } : { json: { value: [{ id: 'other', name: 'Leads2', webUrl: `${SALES}/Lists/Leads2` }], '@odata.nextLink': `${LISTS}?$skiptoken=2` } }));
    expect(await s.shares.resolve(`${SALES}/Lists/Leads/AllItems.aspx`)).to.deep.eq({ kind: 'list', siteId: SITE_ID, listId: 'l5', name: 'Leads', webUrl: `${SALES}/lists/leads/AllItems.aspx` });
  });

  it('answers GraphNotFound when no list of the site has the URL', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', LISTS, () => ({
      json: {
        value: [
          { id: 'x', name: 'Leads', webUrl: 'https://contoso.sharepoint.com/sites/Other/Lists/Leads' },
          { id: 'y', name: 'No URL' },
          { id: 'z', name: 'Odd', webUrl: 'not a url' },
          { id: 'w', name: 'Sub', webUrl: `${SALES}/Sub/Lists/Leads` },
        ],
      },
    }));
    expect(await refusal(s.shares.resolve(`${SALES}/Lists/Leads`))).to.eq('GraphNotFound');
  });

  it('refuses names that would leave their place in the Graph URL, and other host forms before calling Graph', async () => {
    const s = setup();
    const urls = [`${SALES}%2F..%2FOther/Lists/Leads`, `${SALES}:/Lists/Leads`, `${SALES}%3A/Lists/Leads`, `${SALES}/Lists/a%2Fb`, `${SALES}/Lists/Leads%3A`, `${SALES}/Lists/%zz`, 'https://user:secret@contoso.sharepoint.com/:x:/s/Finance/EbXyz123', 'https://contoso.sharepoint.com:8443/sites/Sales', 'https://contoso.sharepoint.com,a,b/sites/Sales', 'https://localhost/sites/Sales', 'https://contoso.sharepoint.com/Lists/Leads/AllItems.aspx'];
    for (const url of urls) expect(await refusal(s.shares.resolve(url)), url).to.eq('InvalidArgument');
    expect(s.t.requests).to.have.length(0);
    expect(s.tokens.asked).to.have.length(0);
  });

  it('sends the URL it checked, not the spelling it was given', async () => {
    const s = setup();
    const url = 'https://contoso.sharepoint.com/:x:/s/Finance/EbXyz123';
    s.t.on('GET', `${BASE}/shares/${encodeSharingUrl(url)}/driveItem`, () => ({ json: { id: 'i1', name: 'Budget.xlsx' } }));
    expect(await s.shares.resolve(`  HTTPS://contoso.sharepoint.com\\:x:/s/Finance/EbXyz123\n`)).to.deep.eq({ kind: 'driveItem', driveId: '', item: { id: 'i1', name: 'Budget.xlsx' } });
  });

  it('does not trust a list found by title when Graph names no webUrl', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', `${LISTS}/Leads`, () => ({ json: { id: 'other', name: 'Leads' } }));
    s.t.on('GET', LISTS, () => ({ json: { value: [{ id: 'l5', name: 'Prospects', webUrl: `${SALES}/Lists/Leads` }] } }));
    expect(await s.shares.resolve(`${SALES}/Lists/Leads`)).to.deep.eq({ kind: 'list', siteId: SITE_ID, listId: 'l5', name: 'Prospects', webUrl: `${SALES}/Lists/Leads` });
    expect(new URL(s.t.requests[1].url).searchParams.get('$select')).to.eq('id,name,webUrl');

    s.t.on('GET', LISTS, () => ({ json: { value: [] } }));
    expect(await refusal(s.shares.resolve(`${SALES}/Lists/Leads`))).to.eq('GraphNotFound');
  });

  it('refuses a subsite, a library and any other path below a site, and says what to paste instead', async () => {
    const s = setup();
    const paths = ['Sub', 'Sub/default.aspx', 'Sub/SitePages/Home.aspx', 'Sub/Lists/Leads/AllItems.aspx', 'Sub/L%69sts/Leads', 'Shared%20Documents/Forms/AllItems.aspx', 'Shared%20Documents/Lists/a.docx', 'SitePages', 'Lists', '/Lists/Leads', '_layouts/15/viewlsts.aspx', 'default.aspx/x'];
    for (const path of paths) {
      const err = await s.shares.resolve(`${SALES}/${path}`).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as Error | null)?.name, path).to.eq('InvalidArgument');
      expect((err as Error).message, path).to.contain('address of the site itself').and.contain('sharing link');
    }
    expect(s.t.requests).to.have.length(0);
  });

  it('compares names decoded and without case', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', LISTS, () => ({ json: { value: [{ id: 'l6', name: 'City', webUrl: `${SALES}/Lists/Łódź` }] } }));
    expect(await s.shares.resolve(`${SALES}/L%69sts/łódź/AllItems.aspx`)).to.include({ kind: 'list', listId: 'l6' });
  });

  it('stops at its page cap and follows only links of the lists of the site', async () => {
    const s = setup();
    s.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
    s.t.on('GET', LISTS, (req) => (s.t.requests.length > 200 ? new Error('no cap') : { json: { value: [], '@odata.nextLink': req.url } }));
    const err = await s.shares.resolve(`${SALES}/Lists/Leads`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).to.be.instanceOf(GraphError);
    expect((err as GraphError).details).to.deep.eq({ graph_code: 'listSearchIncomplete', graph_status: 500 });
    expect(s.t.requests).to.have.length(52);

    for (const link of [`${BASE}/me/messages?$skiptoken=secret`, 'secret']) {
      const other = setup();
      other.t.on('GET', `${BASE}/sites/contoso.sharepoint.com:/sites/Sales`, () => ({ json: { id: SITE_ID } }));
      other.t.on('GET', LISTS, () => ({ json: { value: [], '@odata.nextLink': link } }));
      const refused = await other.shares.resolve(`${SALES}/Lists/Leads`).then(
        () => null,
        (e: unknown) => e,
      );
      // The user sent no next link, so this is not their mistake (400).
      expect(refused).to.be.instanceOf(GraphError);
      expect((refused as GraphError).details).to.deep.eq({ graph_code: 'listSearchLinkRefused', graph_status: 500 });
      expect((refused as GraphError).cause).to.have.property('name', 'InvalidArgument');
      expect(inspect(refused)).not.to.contain('secret');
      expect(other.t.requests).to.have.length(3);
    }
  });

  it('answers a site address that Graph calls a bad request as InvalidArgument, other failures unchanged', async () => {
    const s = setup();
    const site = `${BASE}/sites/files.example:/sites/Sales`;
    s.t.on('GET', site, () => ({ status: 400, json: { error: { code: 'invalidRequest' } } }));
    expect(await refusal(s.shares.resolve('https://files.example/sites/Sales'))).to.eq('InvalidArgument');
    s.t.on('GET', site, () => ({ status: 500, json: { error: { code: 'generalException' } } }));
    expect(await refusal(s.shares.resolve('https://files.example/sites/Sales'))).to.eq('GraphError');
  });

  it('counts the length of the URL it sends', async () => {
    const s = setup();
    expect(await refusal(s.shares.resolve(`https://contoso.sharepoint.com/:x:/s/${'ł'.repeat(400)}`))).to.eq('InvalidArgument');
    expect(s.t.requests).to.have.length(0);
  });
});
