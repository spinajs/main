import { _check_arg, _is_uuid, _trim } from '@spinajs/util';

/** Whether `id`, trimmed, is a v4 uuid: the form `whereUuid` accepts instead of throwing. */
export function isUserUuid(id: string): boolean {
  try {
    _check_arg(_trim(), _is_uuid())(id, 'uuid');
    return true;
  } catch {
    return false;
  }
}
