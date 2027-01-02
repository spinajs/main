import { CONFIGURATION_CONTAINER_KEY } from '@spinajs/configuration';
import { Container, DI_DESCRIPTION_SYMBOL } from '@spinajs/di';
import type { IContainer, IInjectDescriptor } from '@spinajs/di';

/**
 * Gives an owner made with `new` its container, as DI would: the injected `Container` fields and the `@LazyInject` ones,
 * which otherwise read the root. `@Config` keeps its own, see `bindConfigurationContainer`.
 */
export function bindContainer<T extends object>(owner: T, container: IContainer): T {
  for (let type: object = owner.constructor; type !== Function.prototype; type = Object.getPrototypeOf(type) as object) {
    const descriptor = Reflect.getOwnMetadata(DI_DESCRIPTION_SYMBOL, type) as IInjectDescriptor<unknown> | undefined;
    for (const field of descriptor?.inject ?? []) {
      if (field.lazy) Reflect.set(owner, field.autoinjectKey, field.resolveFunc?.(undefined, container));
      else if (field.inject === Container && field.autoinjectKey !== CONFIGURATION_CONTAINER_KEY) Reflect.set(owner, field.autoinjectKey, container);
    }
  }
  return owner;
}
