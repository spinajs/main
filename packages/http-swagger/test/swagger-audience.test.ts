import 'mocha';
import 'reflect-metadata';
import { expect } from 'chai';
import type { Principal } from '@spinajs/principal';
import { audienceOf, withoutAccessDetails } from '../src/audience.js';
import type { IOpenApiDocument } from '../src/interfaces.js';

const user: Principal = { type: 'user', id: 'u1', authenticated: true, source: 'session', attributes: {} };
const anonymous: Principal = { type: 'anonymous', id: 'anonymous', authenticated: false, source: 'anonymous', attributes: {} };

function document(): IOpenApiDocument {
  return {
    openapi: '3.0.3',
    info: { title: 'T', version: '1' },
    paths: {
      '/invoices/{id}': {
        get: {
          description: 'Reads one invoice.\n\nSecond paragraph.\n\n**Access:** requires `invoice:read` on `invoice` (path `id`)',
          responses: { '200': { description: 'ok' }, '401': { $ref: '#/components/responses/Unauthorized' }, '403': { $ref: '#/components/responses/Forbidden' } },
          'x-authz-permission': ['invoice:read'],
          'x-authz-resource': { type: 'invoice', in: 'path', name: 'id' },
          'x-authz-domain': 'tenant',
          'x-authz-unscoped': 'reports read every tenant',
        },
        delete: {
          description: '**Access:** requires `invoice:delete` on `invoice` (anonymous allowed)',
          responses: { '204': { description: 'gone' } },
          security: [],
          'x-authz-permission': ['invoice:delete'],
          'x-authz-anonymous': true,
        },
      },
    },
  };
}

describe('swagger audience', () => {
  describe('audienceOf()', () => {
    it('is anonymous without a principal', () => {
      expect(audienceOf(undefined)).to.equal('anonymous');
      expect(audienceOf({})).to.equal('anonymous');
    });

    it("is signed in with authn-http's authenticated principal", () => {
      expect(audienceOf({ AuthnPrincipal: user })).to.equal('signed-in');
    });

    it("is signed in with authz-http's authenticated principal", () => {
      expect(audienceOf({ Principal: user })).to.equal('signed-in');
    });

    it("follows authz-http's anonymous principal over authn-http's", () => {
      expect(audienceOf({ Principal: anonymous, AuthnPrincipal: user })).to.equal('anonymous');
    });

    it('treats a value that is no principal as none', () => {
      expect(audienceOf({ Principal: { id: 'u1', authenticated: true } })).to.equal('anonymous');
      expect(audienceOf({ AuthnPrincipal: 'u1' })).to.equal('anonymous');
    });
  });

  describe('withoutAccessDetails()', () => {
    it('drops every x-authz-* extension, a middleware one included', () => {
      const spec = document();
      Object.assign(spec.paths['/invoices/{id}'].get, { 'x-authz-custom': 1, 'x-rate-limit': [{ limit: 5, windowSeconds: 60 }] });
      const op = withoutAccessDetails(spec).paths['/invoices/{id}'].get;
      expect(Object.keys(op).filter((k) => k.startsWith('x-authz-'))).to.deep.equal([]);
      expect(Object.keys(op)).to.include('x-rate-limit');
    });

    it('drops the access paragraph and keeps the JSDoc paragraphs', () => {
      const op = withoutAccessDetails(document()).paths['/invoices/{id}'].get;
      expect(op.description).to.equal('Reads one invoice.\n\nSecond paragraph.');
    });

    it('removes a description that held only the access line', () => {
      const op = withoutAccessDetails(document()).paths['/invoices/{id}'].delete;
      expect(op).to.not.have.property('description');
    });

    it('keeps the 401/403 responses and security: []', () => {
      const redacted = withoutAccessDetails(document()).paths['/invoices/{id}'];
      expect(Object.keys(redacted.get.responses)).to.deep.equal(['200', '401', '403']);
      expect(redacted.delete.security).to.deep.equal([]);
    });

    it('keeps x-policies and the policies paragraph', () => {
      const spec = document();
      const get = spec.paths['/invoices/{id}'].get;
      Object.assign(get, { 'x-policies': ['OpeningHoursPolicy'], description: `${get.description}\n\n**Policies applied:**\n- \`OpeningHoursPolicy\`` });
      const op = withoutAccessDetails(spec).paths['/invoices/{id}'].get;
      expect(op['x-policies']).to.deep.equal(['OpeningHoursPolicy']);
      expect(op.description).to.contain('**Policies applied:**');
    });

    it('leaves the full document untouched', () => {
      const spec = document();
      withoutAccessDetails(spec);
      expect(spec.paths['/invoices/{id}'].get['x-authz-permission']).to.deep.equal(['invoice:read']);
      expect(spec.paths['/invoices/{id}'].get.description).to.contain('**Access:**');
    });

    it('drops x-authz-* keys outside the operations too', () => {
      const spec = document();
      Object.assign(spec.paths['/invoices/{id}'], { summary: 'One invoice', 'x-authz-item': 1, parameters: [{ name: 'id', in: 'path', 'x-authz-note': 1 }] });
      Object.assign(spec.paths['/invoices/{id}'].get.responses['200'], { 'x-authz-note': 1 });
      const copy = withoutAccessDetails(spec);
      expect(JSON.stringify(copy)).to.not.contain('x-authz-');
      expect(copy.paths['/invoices/{id}']).to.deep.include({ summary: 'One invoice', parameters: [{ name: 'id', in: 'path' }] });
    });
  });
});
