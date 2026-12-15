import { NoTenant } from '@spinajs/tenancy-http';

import { InvitationsController } from './controllers/InvitationsController.js';

// The token is the authorisation of an acceptance: the route runs with no tenant scope, and with
// @spinajs/tenancy-orm/teams the service enters the invitation's own tenant.
const accept = Object.getOwnPropertyDescriptor(InvitationsController.prototype, 'accept');
if (accept === undefined) throw new Error('@spinajs/teams-http/tenancy: InvitationsController has no accept route');
NoTenant()(InvitationsController.prototype, 'accept', accept);
