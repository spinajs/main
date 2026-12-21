import { _check_arg, _is_uuid } from '@spinajs/util';

/** Whether `id` is exactly a v4 uuid, untrimmed: what `loadUserAsSystem` can match. */
export function isUserUuid(id: string): boolean {
  try {
    _check_arg(_is_uuid())(id, 'uuid');
    return true;
  } catch {
    return false;
  }
}
