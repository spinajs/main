import 'mocha';
import { expect } from 'chai';

import { buildEvent, environmentClass } from '../src/event.js';

describe('usage event', () => {
  it('builds the PostHog capture body', () => {
    const event = buildEvent({
      projectKey: 'phc_key',
      projectId: 'p'.repeat(64),
      machineId: 'm-1',
      packages: { '@spinajs/orm': '4.0.3' },
      environment: 'prod',
      runtime: { node: '22.11.0', platform: 'linux', arch: 'x64' },
    });
    expect(event).to.deep.equal({
      api_key: 'phc_key',
      event: 'spinajs_app_start',
      distinct_id: 'p'.repeat(64),
      properties: {
        machineId: 'm-1',
        packages: { '@spinajs/orm': '4.0.3' },
        node: 22,
        platform: 'linux',
        arch: 'x64',
        env: 'production',
        $geoip_disable: true,
        $process_person_profile: false,
      },
    });
  });

  it('reads the runtime of this process by default', () => {
    const event = buildEvent({ projectKey: '', projectId: 'p', machineId: 'm', packages: {}, environment: 'dev' });
    expect(event.properties.node).to.equal(Number(process.versions.node.split('.')[0]));
    expect(event.properties.platform).to.equal(process.platform);
  });

  it('classes environments', () => {
    expect(environmentClass('dev')).to.equal('development');
    expect(environmentClass('prod')).to.equal('production');
    expect(environmentClass('local')).to.equal('other');
    expect(environmentClass('staging')).to.equal('other');
  });
});
