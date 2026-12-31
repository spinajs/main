import { Config, Configuration } from '@spinajs/configuration';

const DOMAIN_KEY = 'constants.domain';
const PATHS = { ttl: 'constants.ttl', nested: { size: 'constants.nested.size' } } as const;
let reassigned = 'constants.reassigned';
reassigned = 'constants.other';

export class ConstantPaths {
  @Config(DOMAIN_KEY) protected Domain: string;
  @Config(PATHS.ttl) protected Ttl: number;
  @Config('constants.inline') protected Inline: string;
  @Config(reassigned) protected Reassigned: string;

  constructor(protected Cfg: Configuration) {}

  public size(key: string): unknown[] {
    return [this.Cfg.get(PATHS.nested.size), this.Cfg.get(key), this.Cfg.get(['constants', 'list'])];
  }
}
