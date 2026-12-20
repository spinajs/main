import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Controllers, HttpServer } from '@spinajs/http';
import { TestConfiguration, req } from './common.js';
import '../src/index.js';
import { FsBootstrapper, fsService } from '@spinajs/fs';

interface JsonNode {
  [key: string]: JsonNode;
}

describe('Swagger error response components', function () {
  this.timeout(30000);

  let spec: JsonNode;

  before(async () => {
    DI.clearCache();
    DI.setESMModuleSupport();
    DI.register(TestConfiguration).as(Configuration);

    const bootstrapper = DI.resolve(FsBootstrapper);
    bootstrapper.bootstrap();
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
    await DI.resolve(Controllers);

    const server = await DI.resolve<HttpServer>(HttpServer);
    server.start();

    const result = await req().get('docs/swagger.json').set('Accept', 'application/json').send();
    spec = JSON.parse(result.text) as JsonNode;
  });

  after(async () => {
    const server = await DI.resolve<HttpServer>(HttpServer);
    server.stop();
    DI.clearCache();
  });

  it('should register a shared ProblemDetails schema in components.schemas', () => {
    expect(spec.components).to.be.an('object');
    expect(spec.components.schemas).to.be.an('object');
    expect(spec.components.schemas).to.have.property('ProblemDetails');
    expect(spec.components.schemas).to.not.have.property('Error');

    const problem = spec.components.schemas.ProblemDetails;
    expect(problem.type).to.equal('object');
    expect(problem.required).to.have.members(['type', 'title', 'status']);
    expect(problem.properties).to.include.keys(['type', 'title', 'status', 'detail', 'instance', 'code', 'errors', 'stack']);
    expect(problem.properties.status.type).to.equal('integer');
    expect(problem.properties.stack.type).to.equal('string');
  });

  it('should register reusable error response components for documented status codes', () => {
    expect(spec.components.responses).to.be.an('object');
    expect(spec.components.responses).to.include.keys([
      'BadRequest',
      'Unauthorized',
      'Forbidden',
      'NotFound',
      'Conflict',
      'ValidationError',
      'ServerError',
    ]);
  });

  it('each registered component should reference the ProblemDetails schema', () => {
    const names = ['Unauthorized', 'Forbidden', 'NotFound', 'ServerError'];
    const checked = Object.entries(spec.components.responses).filter(([name]) => names.includes(name));
    expect(checked).to.have.length(names.length);
    for (const [, resp] of checked) {
      expect(resp.content).to.have.keys(['application/problem+json']);
      expect(resp.content['application/problem+json'].schema.$ref).to.equal('#/components/schemas/ProblemDetails');
    }
  });

  it('should emit $ref responses on operations for documented standard codes', () => {
    const op = spec.paths['/errors/{id}'].get;
    expect(op.responses['401']).to.have.property('$ref', '#/components/responses/Unauthorized');
    expect(op.responses['403']).to.have.property('$ref', '#/components/responses/Forbidden');
    expect(op.responses['404']).to.have.property('$ref', '#/components/responses/NotFound');
    expect(op.responses['409']).to.have.property('$ref', '#/components/responses/Conflict');
    expect(op.responses['422']).to.have.property('$ref', '#/components/responses/ValidationError');
    expect(op.responses['500']).to.have.property('$ref', '#/components/responses/ServerError');
  });

  it('should keep inline responses when JSDoc provides an explicit type annotation', () => {
    const op = spec.paths['/errors/inline-typed/{id}'].get;
    const resp = op.responses['400'];
    expect(resp.$ref).to.be.undefined;
    expect(resp.description).to.include('inline error string');
    expect(resp.content['application/json'].schema.type).to.equal('string');
  });

  it('documents the 400 of an operation that reads an argument from the request', () => {
    expect(spec.paths['/errors/named-typed/{id}'].get.responses['400']).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
    expect(spec.paths['/errors/named-body'].post.responses['400']).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
  });

  it('documents no 400 for an operation that reads no argument', () => {
    expect(spec.paths['/errors/clean'].get.responses).to.not.have.property('400');
  });

  it('should not register response components for codes that were never used', () => {
    // 418 was never documented anywhere in the test suite
    expect(spec.components.responses).to.not.have.property('ImATeapot');
  });

  it('should still register the default 200 response on routes with no @response tags', () => {
    const op = spec.paths['/errors/clean'].get;
    expect(op.responses).to.have.property('200');
  });

  it('should expand a named DTO in a typed @response into a component $ref', () => {
    const op = spec.paths['/errors/named-typed/{id}'].get;
    const resp = op.responses['404'];
    expect(resp.description).to.include('Named error envelope');
    expect(resp.content['application/json'].schema.$ref).to.equal('#/components/schemas/TestErrorEnvelopeDto');

    const component = spec.components.schemas.TestErrorEnvelopeDto;
    expect(component.type).to.equal('object');
    expect(component.properties.error.properties.code.type).to.equal('string');
    expect(component.example).to.deep.equal({ error: { code: 'NOT_FOUND', message: 'no such thing' }, requestId: 'req-1' });
  });

  it('should expand a named DTO in a documented request body into a component $ref', () => {
    const op = spec.paths['/errors/named-body'].post;
    expect(op.requestBody.content['application/json'].schema.$ref).to.equal('#/components/schemas/TestErrorEnvelopeDto');
  });

  it('should attach @example to the 200 response when the route has no request body', () => {
    const op = spec.paths['/errors/named-typed/{id}'].get;
    const examples = op.responses['200'].content['application/json'].examples;
    expect(examples).to.be.an('object');
    expect(examples['Not found sample'].value).to.deep.equal({ error: { code: 'NOT_FOUND', message: 'no such thing' } });
  });

  it('should keep attaching @example to the request body when the route has one', () => {
    const op = spec.paths['/pets'].post;
    const examples = op.requestBody.content['application/json'].examples;
    expect(examples).to.be.an('object');
    expect(examples['Create pet request'].value).to.deep.equal({ name: 'Rex', type: 'dog', age: 3 });
  });
});
