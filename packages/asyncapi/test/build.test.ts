import 'mocha';
import { expect } from 'chai';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DiagnosticSeverity, Parser } from '@asyncapi/parser';
import { WIRE_EVENTS } from '@spinajs/http-socket-common';
import type { Manifest, SocketControllerEntry } from '@spinajs/manifest';
import { manifestToAsyncApi } from '../src/index.js';
import type { AsyncApiDocument } from '../src/index.js';
import { appBasicManifest } from './support/fixture.js';

const snapshotPath = fileURLToPath(new URL('./__snapshots__/app-basic.asyncapi.json', import.meta.url));
const options = { title: 'app-basic', version: '1.0.0', serverUrl: 'ws://localhost:4557' };

describe('manifestToAsyncApi', () => {
  let manifest: Manifest;
  let doc: AsyncApiDocument;

  before(async () => {
    manifest = await appBasicManifest();
    doc = manifestToAsyncApi(manifest, options);
  });

  it('matches the committed snapshot', () => {
    const rendered = JSON.stringify(doc, null, 2);
    if (!existsSync(snapshotPath)) writeFileSync(snapshotPath, rendered);
    expect(rendered).to.equal(readFileSync(snapshotPath, 'utf8'));
  });

  it('drops x-spinajs-type: the document equals the one built without it', () => {
    const mark = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(mark);
      if (typeof node !== 'object' || node === null) return node;
      const copy = Object.fromEntries(Object.entries(node).map(([key, child]) => [key, mark(child)]));
      return copy.type === 'string' ? { ...copy, 'x-spinajs-type': 'Decimal' } : copy;
    };
    const typed = { ...manifest, schemas: mark(manifest.schemas) as Manifest['schemas'] };
    expect(JSON.stringify(typed.schemas)).to.include('"x-spinajs-type":"Decimal"');
    expect(JSON.stringify(manifestToAsyncApi(typed, options))).to.equal(JSON.stringify(doc));
  });

  it('is valid AsyncAPI 3.0', async () => {
    const { document, diagnostics } = await new Parser().parse(JSON.stringify(doc));
    expect(diagnostics.filter((d) => Number(d.severity) === Number(DiagnosticSeverity.Error))).to.deep.equal([]);

    const resolved = document!.allOperations().all().map((op) => op.messages().all().length);
    expect(resolved).to.deep.equal([1, 1, 1, 1, 1, 1, 1]);
  });

  it('names socket and queue channels and marks idempotent commands', () => {
    expect(Object.keys(doc.channels)).to.deep.equal(['queue/SendMailJob', 'queue/UserCreated', 'socket/chat/events/message', 'socket/chat/history', 'socket/chat/send']);
    expect(doc.operations['chat.send.send']['x-idempotent']).to.equal(true);
    expect(doc.operations['chat.history.receive']['x-spinajs-stream']).to.equal(true);
    expect(doc.channels['queue/SendMailJob']['x-spinajs-routing']).to.equal('queue.routing.SendMailJob');
  });

  it('uses the stream flag for stream replies', () => {
    expect(doc.operations['chat.history.receive']['x-spinajs-stream-frames']).to.deep.equal(['chunk', 'end', 'fail']);
    expect(doc.operations['chat.send.receive']['x-spinajs-stream']).to.equal(undefined);
    expect(doc.components.messages['chat.history.reply']).to.deep.equal({ name: 'chat.history.reply', payload: { $ref: '#/components/schemas/ChatMessage' } });
  });

  it('embeds schemas without $id and x-* keys', () => {
    const copy = structuredClone(manifest);
    copy.schemas['spinajs/app-basic/ChatMessage'] = { ...(copy.schemas['spinajs/app-basic/ChatMessage'] as object), 'x-derived': true, properties: { 'x-keep': { type: 'string' } } };
    const schema = manifestToAsyncApi(copy, options).components.schemas['ChatMessage'];
    expect(schema).to.not.have.property('$id');
    expect(schema).to.not.have.property('x-derived');
    expect(schema).to.have.nested.property('properties.x-keep');
  });

  it('gives two schemas with the same type name a component each', () => {
    const copy = structuredClone(manifest);
    const ids = ['spinajs/billing/ChatMessage', 'spinajs/billing/archive/ChatMessage'];
    copy.schemas[ids[0]] = { type: 'object', properties: { amount: { type: 'number' } } };
    copy.schemas[ids[1]] = { type: 'array', items: { $ref: ids[0] } };
    const chat = copy.socketControllers.find((c) => c.prefix === 'chat')!;
    const history = chat.commands.find((c) => c.name === 'history')!;
    chat.commands.push({ ...history, name: 'invoice', payload: { text: 'ChatMessage', schema: ids[0] }, result: { text: 'ChatMessage', schema: ids[1] } });

    const { messages, schemas } = manifestToAsyncApi(copy, options).components;
    expect(messages['chat.history.reply']).to.have.nested.property('payload.$ref', '#/components/schemas/ChatMessage');
    expect(messages['chat.invoice.request']).to.have.nested.property('payload.$ref', '#/components/schemas/billing_ChatMessage');
    expect(schemas.ChatMessage).to.deep.equal(doc.components.schemas.ChatMessage);
    expect(schemas.billing_ChatMessage).to.deep.equal({ type: 'object', properties: { amount: { type: 'number' } } });
    expect(schemas.billing_archive_ChatMessage).to.deep.equal({ type: 'array', items: { $ref: '#/components/schemas/billing_ChatMessage' } });
  });

  it('carries command timeout, ordering and access extensions', () => {
    const copy = structuredClone(manifest);
    const send = copy.socketControllers[0].commands.find((c) => c.name === 'send')!;
    send.options = { ordered: 'client', timeoutMs: 500 };
    send.access = ['chat:send'];
    const op = manifestToAsyncApi(copy, options).operations['chat.send.send'];
    expect(op).to.include({ 'x-ordered': 'client', 'x-timeout-ms': 500 });
    expect(op['x-authz-permission']).to.deep.equal(['chat:send']);
  });

  it('carries x-authz-permission [] for a command rule whose permissions the build could not read', () => {
    const copy = structuredClone(manifest);
    copy.socketControllers[0].commands.find((c) => c.name === 'send')!.access = [];
    const out = manifestToAsyncApi(copy, options);
    expect(out.operations['chat.send.send']['x-authz-permission']).to.deep.equal([]);
    expect(out.operations['chat.history.send']).to.not.have.property('x-authz-permission');
  });

  it("carries the controller's x-authz-permission on a command without its own rule, [] included", () => {
    const copy = structuredClone(manifest);
    const chat = copy.socketControllers.find((c) => c.prefix === 'chat')!;
    chat.access = ['chat:read'];
    expect(manifestToAsyncApi(copy, options).operations['chat.history.send']['x-authz-permission']).to.deep.equal(['chat:read']);
    const history = chat.commands.find((c) => c.name === 'history')!;
    history.access = ['chat:history'];
    expect(manifestToAsyncApi(copy, options).operations['chat.history.send']['x-authz-permission']).to.deep.equal(['chat:history']);
    history.access = undefined;
    chat.access = [];
    expect(manifestToAsyncApi(copy, options).operations['chat.history.send']['x-authz-permission']).to.deep.equal([]);
  });

  it('adds an error reply message when errorSchemaId is in the manifest', () => {
    const out = manifestToAsyncApi(manifest, { ...options, errorSchemaId: 'spinajs/app-basic/ValidationProblem' });
    expect(out.components.messages['chat.send.error']).to.exist;
    expect(out.components.schemas['ValidationProblem']).to.exist;
  });

  it('is byte-stable across runs', () => {
    expect(JSON.stringify(manifestToAsyncApi(manifest, options))).to.equal(JSON.stringify(doc));
  });

  it('documents a command a socket controller inherits, with the payload it binds', () => {
    const copy = structuredClone(manifest);
    const source = { file: 'src/socket/things.ts', line: 3, col: 1, package: 'app-basic' };
    const things: SocketControllerEntry = {
      id: 'app-basic:ThingsSocket',
      className: 'ThingsSocket',
      prefix: 'things',
      bases: ['app-basic:CrudSocket'],
      commands: [{ name: 'save', handler: 'save', payload: { text: 'ChatMessage', schema: 'spinajs/app-basic/ChatMessage' }, payloadIndex: 0, result: { text: 'void' }, options: {}, policies: [], inheritedFrom: 'app-basic:CrudSocket', source }],
      events: [],
      source,
    };
    copy.socketControllers.push(things);
    const out = manifestToAsyncApi(copy, options);
    expect(out.channels['socket/things/save']).to.deep.include({ address: 'socket/things/save' });
    expect(out.components.messages['things.save.request']).to.deep.equal({ name: 'things.save.request', payload: { $ref: '#/components/schemas/ChatMessage' } });
  });

  describe('requests of a bound contract', () => {
    const message = { text: 'ChatMessage', schema: 'spinajs/app-basic/ChatMessage' };
    const withRequest = (): Manifest => {
      const copy = structuredClone(manifest);
      const chat = copy.socketControllers.find((c) => c.prefix === 'chat')!;
      chat.contract = 'chat';
      copy.socketContracts.push({ id: 'chat', commands: {}, events: {}, clientEvents: {}, requests: { 'chat.typing': { payload: { text: 'void' }, result: message } }, source: chat.source });
      return copy;
    };

    it('documents the question a client receives and the answer it sends', () => {
      const out = manifestToAsyncApi(withRequest(), options);
      const channel = '#/channels/socket~1chat~1requests~1chat.typing';
      expect(out.channels['socket/chat/requests/chat.typing']).to.deep.equal({
        address: 'socket/chat/requests/chat.typing',
        messages: { request: { $ref: '#/components/messages/chat.requests.chat.typing.request' }, reply: { $ref: '#/components/messages/chat.requests.chat.typing.reply' } },
      });
      expect(out.operations['chat.requests.chat.typing.receive']).to.deep.equal({ action: 'receive', channel: { $ref: channel }, messages: [{ $ref: `${channel}/messages/request` }] });
      expect(out.operations['chat.requests.chat.typing.send']).to.deep.equal({ action: 'send', channel: { $ref: channel }, messages: [{ $ref: `${channel}/messages/reply` }] });
      expect(out.components.messages['chat.requests.chat.typing.reply']).to.have.nested.property('payload.$ref', '#/components/schemas/ChatMessage');
    });

    it('adds the error reply and stays valid AsyncAPI 3.0', async () => {
      const out = manifestToAsyncApi(withRequest(), { ...options, errorSchemaId: 'spinajs/app-basic/ValidationProblem' });
      expect(out.operations['chat.requests.chat.typing.send'].messages).to.have.length(2);
      const { diagnostics } = await new Parser().parse(JSON.stringify(out));
      expect(diagnostics.filter((d) => Number(d.severity) === Number(DiagnosticSeverity.Error))).to.deep.equal([]);
    });
  });

  it('stream frames match the socket wire protocol', () => {
    expect(doc.operations['chat.history.receive']['x-spinajs-stream-frames']).to.deep.equal([WIRE_EVENTS.chunk, WIRE_EVENTS.end, WIRE_EVENTS.fail]);
  });

  it("marks the reply of a field-filtered command: optional properties with x-spina-fields (G16)", () => {
    const m = structuredClone(manifest);
    const history = m.socketControllers.find((c) => c.prefix === 'chat')!.commands.find((c) => c.name === 'history')!;
    Object.assign(history, { access: ['chat:read'], fields: 'filter-rows' });
    const out = manifestToAsyncApi(m, options);
    expect((out.components.messages['chat.history.reply'] as { payload: unknown }).payload).to.deep.equal({
      type: 'object',
      properties: { id: { type: 'string', 'x-spina-fields': 'chat:read' }, text: { type: 'string', 'x-spina-fields': 'chat:read' } },
      additionalProperties: false,
    });
    expect((out.components.schemas.ChatMessage as { required?: unknown }).required).to.deep.equal(['id', 'text']);
  });

  it('marks the properties of every member of a field-filtered union reply', () => {
    const m = structuredClone(manifest);
    const history = m.socketControllers.find((c) => c.prefix === 'chat')!.commands.find((c) => c.name === 'history')!;
    m.schemas['test/NullableMessage'] = { anyOf: [{ $ref: history.result.schema }, { type: 'null' }] };
    Object.assign(history, { access: ['chat:read'], fields: 'filter', result: { text: 'ChatMessage | null', schema: 'test/NullableMessage' } });
    expect((manifestToAsyncApi(m, options).components.messages['chat.history.reply'] as { payload: unknown }).payload).to.deep.equal({
      anyOf: [
        {
          type: 'object',
          properties: { id: { type: 'string', 'x-spina-fields': 'chat:read' }, text: { type: 'string', 'x-spina-fields': 'chat:read' } },
          additionalProperties: false,
        },
        { type: 'null' },
      ],
    });
  });

  it('keeps a reference to something else than a component in a field-filtered reply', () => {
    const m = structuredClone(manifest);
    const history = m.socketControllers.find((c) => c.prefix === 'chat')!.commands.find((c) => c.name === 'history')!;
    m.schemas['test/Page'] = { type: 'array', items: { $ref: '#/$defs/row' }, $defs: { row: { type: 'string' } } };
    Object.assign(history, { access: ['chat:read'], fields: 'filter', result: { text: 'Page', schema: 'test/Page' } });
    expect((manifestToAsyncApi(m, options).components.messages['chat.history.reply'] as { payload: unknown }).payload).to.deep.equal(m.schemas['test/Page']);
  });

  it("marks the reply of a field-filtered command without a readable permission with x-spina-fields: ''", () => {
    const m = structuredClone(manifest);
    const history = m.socketControllers.find((c) => c.prefix === 'chat')!.commands.find((c) => c.name === 'history')!;
    Object.assign(history, { access: [], fields: 'filter' });
    expect((manifestToAsyncApi(m, options).components.messages['chat.history.reply'] as { payload: unknown }).payload).to.deep.equal({
      type: 'object',
      properties: { id: { type: 'string', 'x-spina-fields': '' }, text: { type: 'string', 'x-spina-fields': '' } },
      additionalProperties: false,
    });
  });

  it("marks the reply of a command without its own @SocketAccess under a controller's unread rule with x-spina-fields: ''", () => {
    const m = structuredClone(manifest);
    Object.assign(m.socketControllers.find((c) => c.prefix === 'chat')!, { access: [], fields: 'filter' });
    expect((manifestToAsyncApi(m, options).components.messages['chat.history.reply'] as { payload: unknown }).payload).to.deep.include({
      properties: { id: { type: 'string', 'x-spina-fields': '' }, text: { type: 'string', 'x-spina-fields': '' } },
    });
  });

  it("marks the reply of a command without its own @SocketAccess under a controller's fields, with the controller's permission", () => {
    const m = structuredClone(manifest);
    const chat = m.socketControllers.find((c) => c.prefix === 'chat')!;
    Object.assign(chat, { access: ['chat:read'], fields: 'filter' });
    const reply = (out: ReturnType<typeof manifestToAsyncApi>) => (out.components.messages['chat.history.reply'] as { payload: unknown }).payload;
    expect(reply(manifestToAsyncApi(m, options))).to.deep.include({ properties: { id: { type: 'string', 'x-spina-fields': 'chat:read' }, text: { type: 'string', 'x-spina-fields': 'chat:read' } } });

    Object.assign(chat.commands.find((c) => c.name === 'history')!, { access: ['chat:history'] });
    expect(reply(manifestToAsyncApi(m, options))).to.deep.equal({ $ref: '#/components/schemas/ChatMessage' });
  });
});

