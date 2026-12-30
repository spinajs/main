import { expect } from 'chai';
import { analyzePackage } from '../../src/analyze-package.js';
import { createContext } from '../../src/context.js';
import { routeWithoutPolicy } from '../../src/doctor/rules/route-without-policy.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { fixture } from '../doctor/fixture.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';

const doctorContext = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };

describe('policies mounted by factory decorators', () => {
  describe('on the routes of an application', () => {
    const unit = fixtureProgram('unit');
    const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
    const file = unit.sourceFiles.find((f) => f.fileName.endsWith('/factory-policies.ts'))!;
    const [slots, slotsClass] = extractControllers(ctx, file);
    const policies = (handler: string) => slots.routes.find((r) => r.handler === handler)!.policies;
    const stats = [[{ type: 'TelemetryAccessPolicy', options: ['stats'] }]];

    it('are recorded with the arguments of the decorator, on a route and on a class', () => {
      expect(policies('imported')).to.deep.equal(stats);
      expect(slotsClass.policies).to.deep.equal(stats);
    });

    it('are followed through an import alias', () => {
      expect(policies('aliased')).to.deep.equal(stats);
    });

    it('are not read from a decorator of the application', () => {
      expect(policies('own')).to.deep.equal([]);
    });
  });

  it('guard every telemetry endpoint, so doctor reports none of them', async function () {
    this.timeout(300000);
    const { controllers } = await analyzePackage({ tsconfig: '../telemetry/tsconfig.build.json', packageRoot: '../telemetry' });
    const guards = controllers.flatMap((c) => c.routes).map((r) => `${r.handler}: ${JSON.stringify(r.policies)}`);
    expect(guards).to.include('getStats: [[{"type":"TelemetryAccessPolicy","options":["stats"]}]]');
    expect(routeWithoutPolicy.run(fixture({ controllers }), doctorContext)).to.deep.equal([]);
  });
});
