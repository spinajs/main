import { type Class, getTypeName, type IContainer, isConstructor } from '@spinajs/di';

/**
 * The class whose options schema applies to `container.resolve(type)`: the one DI builds, which is another than `type`
 * when a class is registered over it (`DI.register(Sub).as(Base)`). For a factory it is the class the factory stands in
 * for, because what a factory builds is not known. Undefined for a name no class is registered under.
 */
export function implementationClassOf(container: IContainer, type: Class<unknown> | string): Class<unknown> | undefined {
  const named = typeof type === 'string' ? undefined : type;
  const registered: unknown = container.getRegisteredTypes(type)?.at(-1) ?? named;
  if (!isConstructor(registered)) return named;

  // From here on as Container.followRegistered(), which runs in the container that owns the registration of `type`.
  const { Registry: registry } = ownerOf(container, type);
  const seen = new Set<unknown>([registered]);
  let current = registered;
  for (;;) {
    const next: unknown = registry.getTypes(current)?.at(-1);
    if (!isConstructor(next) || seen.has(next)) return current;
    // Keys are names: an ancestor's own class of this name is not a redirect for the class that replaces it here.
    if (getTypeName(next) === getTypeName(current) && !registry.hasRegistered(current, false)) return current;
    seen.add(next);
    current = next;
  }
}

function ownerOf(container: IContainer, type: Class<unknown> | string): IContainer {
  for (let c: IContainer | undefined = container; c; c = c.Parent) {
    if (c.Registry.ownsRegistration(type)) return c;
  }
  return container;
}
