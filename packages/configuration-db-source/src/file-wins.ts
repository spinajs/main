import type { Configuration } from '@spinajs/configuration-common';
import _ from 'lodash';

/**
 * Whether the row of `slug` must not reach the configuration: `configuration_db_source.fileWins` lists its path, one above
 * it or one below it, and a config file set the deeper of the two.
 */
export function fileWins(configuration: Configuration, slug: string): boolean {
  const row = _.toPath(slug);
  // Schema defaults are not filled in yet while the source loads.
  return configuration.get<string[]>('configuration_db_source.fileWins', []).some((listed) => {
    const path = _.toPath(listed);
    const shared = Math.min(path.length, row.length);
    return _.isEqual(_.take(path, shared), _.take(row, shared)) && configuration.originOf(path.length > row.length ? path : row) === 'file';
  });
}
