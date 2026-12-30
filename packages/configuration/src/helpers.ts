import { Configuration } from '@spinajs/configuration-common';
import { get, ResolveException } from '@spinajs/di';
import { _check_arg, _non_empty, _non_null, _non_undefined } from '@spinajs/util';

/**
 *
 * Get configuration value from path
 *
 * @param path
 * @returns
 */
export function cfg<T>(path: string, defaultValue?: T): T {
  const configuration = get(Configuration);
  if (!configuration) {
    throw new ResolveException('Configuration service is not registered in DI container, register it to use cfg function');
  }

  _check_arg(_non_empty())(path, 'path');

  // only null / undefined are invalid config values - empty arrays, empty objects
  // and falsy primitives ( 0, '', false ) are legitimate configuration
  return _check_arg(_non_null(), _non_undefined())(configuration.get<T>(path, defaultValue), path);
}
