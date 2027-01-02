import { ServiceNotFound } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

/** One finding of the boot check and of authn:check-config. */
export interface AuthnConfigFinding {
  readonly topic: 'strategies' | 'secrets' | 'proxy' | 'env' | 'mfa' | 'schema' | 'throttle' | 'session';
  readonly level: 'error' | 'warning';
  readonly message: string;
}

/**
 * Our readers' InvalidOption and ServiceNotFound messages name keys, names and services only; another error may echo a
 * value, so only its class is given, with `during` saying what failed.
 */
export const safeMessage = (e: unknown, during: string): string => (e instanceof InvalidOption || e instanceof ServiceNotFound ? e.message : `${e instanceof Error ? e.name : typeof e} while ${during}`);
