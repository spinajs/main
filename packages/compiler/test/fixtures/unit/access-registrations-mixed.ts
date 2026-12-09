import { registerAccessResource } from '@spinajs/authz-orm';
import { Mixed, OwnDecorated } from './access-registrations-lookalike.js';

registerAccessResource(Mixed, 'mixed', { owner: 'OwnerId' });
registerAccessResource(Mixed, 'mixed', { owner: 'OwnerId' });
registerAccessResource(Mixed, 'mixed', { owner: 'ReviewerId' });
registerAccessResource(OwnDecorated, 'own-decorated');
