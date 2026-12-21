import { expect } from 'chai';
import 'mocha';

import { GraphClient } from '../src/index.js';
import type { GraphTeams, MailBody } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';
const TEAM = 'fbe2bf47-16c8-47cf-b4a5-4b9b187c508b';
const CHANNEL = '19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2';
const CHAT = '19:2da4c29f6d7041eca70b638b43d45437@thread.v2';
const HI: MailBody = { contentType: 'text', content: 'Hi' };

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a rejection');
}

describe('msgraph: Teams messages', () => {
  it('posts a channel message with ChannelMessage.Send', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/teams/${TEAM}/channels/${encodeURIComponent(CHANNEL)}/messages`, () => ({ status: 201, json: { id: 'm1' } }));
    const tokens = new FakeGraphTokenSource();
    expect((await new GraphClient({ transport: t, tokens }).teams.channelMessage(TEAM, CHANNEL, { contentType: 'html', content: '<b>Hi</b>' })).id).to.eq('m1');
    expect(t.jsonOf(0)).to.deep.eq({ body: { contentType: 'html', content: '<b>Hi</b>' } });
    expect(tokens.asked).to.deep.eq([['ChannelMessage.Send']]);
  });

  it('posts a chat message with ChatMessage.Send', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/chats/${encodeURIComponent(CHAT)}/messages`, () => ({ status: 201, json: { id: 'm2' } }));
    const tokens = new FakeGraphTokenSource();
    await new GraphClient({ transport: t, tokens }).teams.chatMessage(CHAT, { contentType: 'text', content: 'Hi' });
    expect(tokens.asked).to.deep.eq([['ChatMessage.Send']]);
  });

  it('refuses an empty message and one over 28 KB', async () => {
    const t = new FakeGraphTransport();
    const teams = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).teams;
    for (const content of ['', 'x'.repeat(28 * 1024 + 1), 'ż'.repeat(14 * 1024) + 'x']) {
      expect((await rejection(teams.channelMessage(TEAM, CHANNEL, { contentType: 'text', content }))).name).to.eq('InvalidArgument');
      expect((await rejection(teams.chatMessage(CHAT, { contentType: 'text', content }))).name).to.eq('InvalidArgument');
    }
    expect(t.requests).to.have.length(0);
  });

  it('counts the size in UTF-8 bytes and accepts exactly 28 KB', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/*`, () => ({ status: 201, json: { id: 'm3' } }));
    const teams = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).teams;
    const body: MailBody = { contentType: 'text', content: 'ż'.repeat(14 * 1024) };
    await teams.channelMessage(TEAM, CHANNEL, body);
    await teams.chatMessage(CHAT, body);
    expect(t.requests).to.have.length(2);
  });

  it('accepts the id forms of one-to-one, group and meeting chats', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/chats/*`, () => ({ status: 201, json: { id: 'm4' } }));
    const teams = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).teams;
    const ids = ['19:8b081ef6-4792-4def-b2c9-c363a1bf41d5_5031bb31-22c0-4f6f-9f73-91d34ab2b32d@unq.gbl.spaces', CHAT, '19:meeting_MjdhNjM4YzUtYzExZi00OTFkLTkzZTAtNTVlNmZmMDhkNGU2@thread.v2'];
    for (const id of ids) await teams.chatMessage(id, HI);
    expect(t.requests.map((r) => r.url)).to.deep.eq(ids.map((id) => `${BASE}/chats/${encodeURIComponent(id)}/messages`));
  });

  it('refuses, before any request, an id that could address another resource', async () => {
    const t = new FakeGraphTransport();
    const tokens = new FakeGraphTokenSource();
    const teams = new GraphClient({ transport: t, tokens }).teams;
    for (const id of ['', '.', '..', 'a/b', '../../chats/x', `${CHANNEL}/messages/1/replies`, '%2e%2e', 'a%2Fb', 'a\\b', 'a?b', 'a#b', ' a', `${CHAT}\n`]) {
      for (const run of [() => teams.channelMessage(id, CHANNEL, HI), () => teams.channelMessage(TEAM, id, HI), () => teams.chatMessage(id, HI)]) {
        expect((await rejection(run())).name, JSON.stringify(id)).to.eq('InvalidArgument');
      }
    }
    expect(t.requests).to.have.length(0);
    expect(tokens.asked).to.have.length(0);
  });

  it('refuses a content type that is not text or html instead of choosing one', async () => {
    const t = new FakeGraphTransport();
    const teams = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).teams;
    // Untyped input, as a caller outside the HTTP routes may pass it.
    const bodies: MailBody[] = JSON.parse('[{"contentType":"HTML","content":"<b>Hi</b>"},{"content":"Hi"},{"contentType":"text","content":5},null]');
    for (const body of bodies) {
      expect((await rejection(teams.channelMessage(TEAM, CHANNEL, body))).name, JSON.stringify(body)).to.eq('InvalidArgument');
      expect((await rejection(teams.chatMessage(CHAT, body))).name, JSON.stringify(body)).to.eq('InvalidArgument');
    }
    expect(t.requests).to.have.length(0);
  });

  it('sends a message once when it may have been posted, and again only after 429', async () => {
    const calls = [(teams: GraphTeams) => teams.channelMessage(TEAM, CHANNEL, HI), (teams: GraphTeams) => teams.chatMessage(CHAT, HI)];
    for (const run of calls) {
      for (const answer of [{ status: 503, headers: { 'retry-after': '0' } }, { status: 504 }, new Error('socket hang up')]) {
        const t = new FakeGraphTransport().on('POST', `${BASE}/*`, () => answer);
        await rejection(run(new GraphClient({ transport: t, tokens: new FakeGraphTokenSource(), sleep: async () => {} }).teams));
        expect(t.requests).to.have.length(1);
      }
      const t = new FakeGraphTransport();
      t.on('POST', `${BASE}/*`, () => (t.requests.length === 1 ? { status: 429 } : { status: 201, json: { id: 'm5' } }));
      expect((await run(new GraphClient({ transport: t, tokens: new FakeGraphTokenSource(), sleep: async () => {} }).teams)).id).to.eq('m5');
      expect(t.requests).to.have.length(2);
    }
  });
});
