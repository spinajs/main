import { PasswordService } from '@spinajs/authn/contracts';

import { serviceRegistered } from '../policies/v3/groups.js';

/** 404 while no PasswordService is registered: the admin password reset is off. */
export class PasswordServiceRegistered extends serviceRegistered(PasswordService, 'the password routes are off: no PasswordService is registered') {}
