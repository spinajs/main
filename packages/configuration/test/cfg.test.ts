import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration-common';

import { FrameworkConfiguration } from '../src/configuration.js';
import { cfg } from '../src/helpers.js';

class TestConfiguration extends FrameworkConfiguration {}

describe('configuration helpers', () => {
  let config: Configuration;

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
  });

  after(() => {
    DI.clearCache();
    DI.unregister(TestConfiguration);
  });

  beforeEach(async () => {
    DI.clearCache();
    config = await DI.resolve(Configuration);
  });

  describe('cfg', () => {
    it('returns configured value', () => {
      config.set('cfg.test.value', 42);
      expect(cfg('cfg.test.value')).to.eq(42);
    });

    it('returns default when path missing', () => {
      expect(cfg('cfg.test.missing', 'def')).to.eq('def');
    });

    it('throws on null / undefined value without default', () => {
      expect(() => cfg('cfg.test.missing')).to.throw();
    });

    it('allows empty array and empty object values', () => {
      config.set('cfg.test.emptyArr', []);
      config.set('cfg.test.emptyObj', {});

      expect(cfg('cfg.test.emptyArr')).to.deep.eq([]);
      expect(cfg('cfg.test.emptyObj')).to.deep.eq({});
    });

    it('allows falsy primitive values', () => {
      config.set('cfg.test.zero', 0);
      config.set('cfg.test.false', false);
      config.set('cfg.test.emptyStr', '');

      expect(cfg('cfg.test.zero')).to.eq(0);
      expect(cfg('cfg.test.false')).to.eq(false);
      expect(cfg('cfg.test.emptyStr')).to.eq('');
    });
  });
});
