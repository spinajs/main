import type { Class } from '@spinajs/di';
import type { MountCondition } from '@spinajs/http';
import '@spinajs/authn/register-schema';
import { MfaEnrolmentService } from '@spinajs/authn/contracts';

import { mfaPolicyOf } from './policies/v3/mfa.js';

/** True while every one of `services` is registered. */
export const registered =
  (...services: Class<unknown>[]): MountCondition =>
  (container) =>
    services.every((service) => container.hasRegistered(service));

/**
 * True while login asks for the step of the registered MfaEnrolmentService. A factor enrolled there that login never
 * asks for would only look like a second factor.
 */
export const mfaEnrolmentOn: MountCondition = async (container, config) => {
  if (!container.hasRegistered(MfaEnrolmentService)) return false;
  const enrolment = await container.resolve(MfaEnrolmentService);
  const policy = await mfaPolicyOf(container, config.get<string>('authn.mfa.policy.service'));
  return enrolment.enabled((await policy.steps()).values());
};
