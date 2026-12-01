import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration-common';
import { SHARED_SCOPE } from '@spinajs/configuration-db-source';
import { ConfigScopeRefused } from './errors.js';

/** The scope of the rows the api serves: the shared ones, to a request that reads no configuration branch. */
export function requestScope(configuration: Configuration | undefined = DI.get(Configuration) ?? undefined): string {
  const active = configuration?.activeBranches() ?? [];
  if (active.length === 0) return SHARED_SCOPE;
  throw new ConfigScopeRefused(`the configuration api serves the shared rows; this request reads the configuration branches ${active.join(', ')}`);
}
