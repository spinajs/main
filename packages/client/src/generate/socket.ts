import { contractOfController, socketFullName, type SocketCommandEntry, type SocketControllerEntry, type TypeRef } from '@spinajs/manifest';
import { propertyKey, type TypeContext } from './ts-type.js';

export function contractName(prefix: string, className: string): string {
  const words = (prefix || className).split(/[^A-Za-z0-9]+/).filter(Boolean);
  const camel = words.map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() : w.charAt(0).toUpperCase()) + w.slice(1)).join('');
  return `${/^[0-9]/.test(camel) ? '_' : ''}${camel}Contract`;
}

/** The `fields` http-socket applies to a command: its own `@SocketAccess` rule's, else its controller's. */
export function commandFields(controller: SocketControllerEntry, command: SocketCommandEntry): SocketCommandEntry['fields'] {
  return command.access ? command.fields : controller.fields;
}

/** The events the server sends, by full name. Only a bound contract states them: `controller.events` are the client's. */
export function serverEvents(controller: SocketControllerEntry, ctx: TypeContext): [string, TypeRef][] {
  return Object.entries(contractOfController(ctx.manifest, controller)?.events ?? {});
}

export function emitContract(controller: SocketControllerEntry, ctx: TypeContext): string {
  const key = (name: string) => propertyKey(socketFullName(controller.prefix, name));
  const commands = controller.commands.map((c) => {
    const type = ctx.typeOf(c.result);
    const result = commandFields(controller, c) && type !== 'void' ? ctx.redacted(type) : type;
    return `${key(c.name)}: [${ctx.typeOf(c.payload)}, ${c.stream ? `AsyncIterable<${result}>` : result}]`;
  });
  const events = serverEvents(controller, ctx).map(([name, payload]) => `${propertyKey(name)}: ${ctx.typeOf(payload)}`);
  const clientEvents = controller.events.map((e) => `${key(e.name)}: ${ctx.typeOf(e.payload)}`);
  const requests = Object.entries(contractOfController(ctx.manifest, controller)?.requests ?? {}).map(([name, r]) => `${propertyKey(name)}: [${ctx.typeOf(r.payload)}, ${ctx.typeOf(r.result)}]`);
  return [
    `export const ${contractName(controller.prefix, controller.className)} = defineContract<{`,
    `  commands: { ${commands.join('; ')} };`,
    `  events: { ${events.join('; ')} };`,
    `  clientEvents: { ${clientEvents.join('; ')} };`,
    ...(requests.length ? [`  requests: { ${requests.join('; ')} };`] : []),
    '}>();',
  ].join('\n');
}
