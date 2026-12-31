import type { Class } from '@spinajs/di';

export type OptionsCheck = <T extends object>(type: Class<unknown>, options: T, path?: string) => T;

/**
 * Class metadata: the check of a class with an options schema. The decorators read it from the class instead of
 * importing the check, because the browser entry exports them and must not load Ajv.
 */
export const OPTIONS_CHECK = Symbol.for('spinajs:options-check');

export const optionsCheckOf = (type: object): OptionsCheck | undefined => Reflect.getMetadata(OPTIONS_CHECK, type) as OptionsCheck | undefined;
