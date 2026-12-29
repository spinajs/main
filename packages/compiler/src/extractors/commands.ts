import type { CliCommandEntry } from '@spinajs/manifest';
import { decoratedClasses, type Extractor, type ExtractorContext } from '../context.js';
import { decoratorsOf, findDecorator, literalValue, type DecoratorInfo } from '../decorators.js';
import { asPlainObject } from '@spinajs/util';

interface CommandMeta {
  nameAndArgs?: string;
  description?: string;
  parent?: string;
}

// Positional form: (value, required, description); object form: ({ <key>, description }).
function describedItem(d: DecoratorInfo, key: 'flags' | 'name', ctx: ExtractorContext): { value: string; description?: string } {
  const first = literalValue(d.args[0], ctx);
  const item = typeof first === 'string' ? { [key]: first, description: literalValue(d.args[2], ctx) } : asPlainObject(first);
  const value = item?.[key];
  const description = item?.description;
  return { value: typeof value === 'string' ? value : '', ...(typeof description === 'string' && description ? { description } : {}) };
}

function commandMeta(d: DecoratorInfo, ctx: ExtractorContext): CommandMeta {
  const first = literalValue(d.args[0], ctx);
  if (typeof first === 'string') return { nameAndArgs: first, description: literalValue(d.args[1], ctx) as string | undefined };
  return typeof first === 'object' && first !== null ? first : {};
}

export const extractCommands: Extractor<CliCommandEntry> = (ctx, file) => {
  const out: CliCommandEntry[] = [];
  for (const { node: st, decorator: cmd } of decoratedClasses(file, (node) => findDecorator(node, 'Command'))) {
    if (!ctx.isSubclassOf(st, 'CliCommand', '@spinajs/cli')) continue;
    const meta = commandMeta(cmd, ctx);
    const decs = decoratorsOf(st);
    out.push({
      name: (meta.nameAndArgs ?? st.name.text).split(/\s+/)[0],
      className: st.name.text,
      ...(meta.description ? { description: meta.description } : {}),
      options: decs.filter((d) => d.name === 'Option').map((d) => describedItem(d, 'flags', ctx)).map(({ value: flags, ...rest }) => ({ flags, ...rest })),
      arguments: decs.filter((d) => d.name === 'Argument').map((d) => describedItem(d, 'name', ctx)).map(({ value: name, ...rest }) => ({ name, ...rest })),
      ...(meta.parent ? { parent: meta.parent } : {}),
      source: ctx.sourceRef(st),
    });
  }
  return out;
};
