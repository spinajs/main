import { InvalidArgument } from '@spinajs/exceptions';
import type { InvalidInput } from './paging.js';

export const throwInvalidArgument: InvalidInput = (field, message) => {
  throw new InvalidArgument(message, field);
};
