/** A queue message: the class of an event or job. */
export const MESSAGE = 'ClassDeclaration:matches([superClass.name=/^Queue(Job|Event|Message)$/], :has(> Decorator[expression.callee.name=/^(Job|Event)$/]))';

const DATES = new Set(['Date', 'DateTime']);

// `User | undefined` and `User[]` name the type as `User` does; `User['Uuid']` is a plain value.
const namesIn = (type) => {
  if (type?.type === 'TSUnionType') return type.types.flatMap(namesIn);
  if (type?.type === 'TSArrayType') return namesIn(type.elementType);
  return type?.type === 'TSTypeReference' ? [type.typeName.name] : [];
};

/** A message travels as JSON: an `Error` arrives as `{}`, a date as text, and a model takes every column along. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      date: '"{{field}}" is a {{name}} and arrives as text. Restore it in hydrate(), as EmailSent does, or send an ISO string.',
      error: '"{{field}}" is an Error and arrives as {}. Send its message or a reason code as a string.',
      model: '"{{field}}" is the model {{name}}: its columns go to the broker. Send its id and load the row in the handler.',
    },
  },
  create: (context) => {
    const models = new Set();
    return {
      'ImportDeclaration[source.value=/[/]models[/]/] > *.specifiers': (node) => models.add(node.local.name),
      [`${MESSAGE} > ClassBody`]({ body }) {
        const restores = body.some(({ key }) => key?.name === 'hydrate');
        const kindOf = (name) => (name === 'Error' ? 'error' : models.has(name) ? 'model' : DATES.has(name) && !restores ? 'date' : undefined);
        const params = body.find(({ kind }) => kind === 'constructor')?.value.params ?? [];
        const properties = params.filter(({ type }) => type === 'TSParameterProperty').map(({ parameter }) => parameter.left ?? parameter);

        for (const node of [...body.filter(({ type }) => type === 'PropertyDefinition'), ...properties]) {
          const name = namesIn(node.typeAnnotation?.typeAnnotation).find(kindOf);
          if (name) context.report({ node, messageId: kindOf(name), data: { field: (node.key ?? node).name, name } });
        }
      },
    };
  },
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/users/src/events/UserCreated.ts': 1,
  'packages/users/src/events/UserLoginFailed.ts': 1,
  'packages/users/src/events/UserMetadataChange.ts': 1,
};
