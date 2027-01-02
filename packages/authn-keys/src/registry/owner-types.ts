import type { KeyOwner } from '@spinajs/authn/contracts';

export const KEY_OWNER_TYPES: readonly KeyOwner['type'][] = ['user', 'service', 'agent'];
