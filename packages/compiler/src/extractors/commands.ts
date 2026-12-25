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
function describedItem(d: DecoratorInfo, ctx: ExtractorContext): { value: string; description?: string } {
  const v = literalValue(d.args[0], ctx);
  const value = typeof v === 'string' ? v : '';
  const description = typeof v === 'string' ? literalValue(d.args[2], ctx) : asPlainObject(v)?.description;
  return { value, ...(typeof description === 'string' && description ? { description } : {}) };
}

function optionOf(d: DecoratorInfo, ctx: ExtractorContext): CliCommandEntry['options'][number] {
  const { value, description } = describedItem(d, ctx);
  const flags = asPlainObject(literalValue(d.args[0], ctx))?.flags;
  return { flags: typeof flags === 'string' ? flags : value, ...(description ? { description } : {}) };
}

function argumentOf(d: DecoratorInfo, ctx: ExtractorContext): CliCommandEntry['arguments'][number] {
  const { value, description } = describedItem(d, ctx);
  const name = asPlainObject(literalValue(d.args[0], ctx))?.name;
  return { name: typeof name === 'string' ? name : value, ...(description ? { description } : {}) };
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
      options: decs.filter((d) => d.name === 'Option').map((d) => optionOf(d, ctx)),
      arguments: decs.filter((d) => d.name === 'Argument').map((d) => argumentOf(d, ctx)),
      ...(meta.parent ? { parent: meta.parent } : {}),
      source: ctx.sourceRef(st),
    });
  }
  return out;
};
