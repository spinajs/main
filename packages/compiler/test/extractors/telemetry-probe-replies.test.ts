import { expect } from 'chai';
import type { ManifestFragment } from '@spinajs/manifest';
import { analyzePackage } from '../../src/analyze-package.js';

interface ISchema {
  $ref?: string;
  required?: string[];
  properties?: Record<string, ISchema>;
  items?: ISchema;
}

describe('the replies of the telemetry probes', function () {
  this.timeout(180_000);

  let fragment: ManifestFragment;

  before(async () => {
    fragment = await analyzePackage({ tsconfig: '../telemetry/tsconfig.build.json', packageRoot: '../telemetry', declaredDirsOnly: true });
  });

  const resolved = (schema: ISchema | undefined): ISchema => (schema?.$ref ? resolved(fragment.schemas[schema.$ref] as ISchema | undefined) : (schema ?? {}));
  const replyOf = (path: string): ISchema => {
    const route = fragment.controllers.flatMap((c) => c.routes).find((r) => r.fullPath === path);
    expect(route?.returnType?.schema, `${path} has a schema`).to.be.a('string');
    return resolved({ $ref: route?.returnType?.schema });
  };
  const keysOf = (schema: ISchema): string[] => Object.keys(schema.properties ?? {});

  it('publishes every field of /telemetry/health; the process fields are optional', () => {
    const reply = replyOf('/telemetry/health');

    expect(keysOf(reply)).to.have.members(['status', 'manifest', 'startedAt', 'uptimeMs', 'pid', 'node', 'version']);
    expect(reply.required).to.have.members(['status', 'manifest']);
  });

  it('publishes every field of /telemetry/ready, those of a check included', () => {
    const reply = replyOf('/telemetry/ready');
    const check = resolved(resolved(reply.properties?.checks).items);

    expect(keysOf(reply)).to.have.members(['status', 'checks']);
    expect(keysOf(check)).to.have.members(['name', 'status', 'durationMs', 'message', 'data']);
    expect(check.required).to.have.members(['name', 'status', 'durationMs']);
  });
});
