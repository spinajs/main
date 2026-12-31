import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Controllers } from '@spinajs/http';
import { FsBootstrapper, fsService } from '@spinajs/fs';
import { TestConfiguration } from './common.js';
import { SwaggerService } from '../src/index.js';

describe('Swagger spec built before anything resolved Controllers', function () {
  this.timeout(30000);

  before(async () => {
    DI.clearCache();
    DI.register(TestConfiguration).as(Configuration);

    DI.resolve(FsBootstrapper).bootstrap();
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
  });

  after(() => {
    DI.clearCache();
  });

  it('documents the controllers on the first build', async () => {
    expect(DI.get(Controllers), 'Controllers must not be resolved yet').to.not.be.ok;

    const service = await DI.resolve(SwaggerService);
    const spec = await service.buildSpec();

    expect(spec.paths).to.have.property('/streams/ticks');
  });
});
