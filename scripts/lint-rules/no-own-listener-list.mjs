// `listeners`, `drainListeners`, `shutdownHooks`, `_onClose`
const NAME = /([Ll]istener|[Ss]ubscriber|[Oo]bserver|[Hh]ook)s$|^_?on[A-Z]/;
const isFunction = (type) => type?.type === 'TSFunctionType' || (type?.type === 'TSTypeReference' && /(Listener|Subscriber)$/.test(type.typeName.name));

/** An array, Set or Map of functions, written as a type or as `new Set<() => void>()`. */
function isList(type) {
  if (type?.type === 'TSTypeOperator') return isList(type.typeAnnotation);
  if (type?.type === 'TSArrayType') return isFunction(type.elementType);
  const name = type?.typeName?.name ?? type?.callee?.name;
  const args = type?.typeArguments?.params ?? [];
  if (/^(Array|ReadonlyArray|Set)$/.test(name)) return isFunction(args[0]);
  return /^(Map|WeakMap)$/.test(name) && isList(args[1]);
}

/** In a plain list a listener that throws stops the others and its caller, and one that rejects ends the process. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { list: 'Keep listeners in a ListenerSet of @spinajs/util: it reports a failed listener, still calls the others, and add() returns the function that removes it.' },
  },
  create: (context) => ({
    ":matches(NewExpression[callee.name='EventEmitter'], ClassDeclaration[superClass.name='EventEmitter'])": (node) => context.report({ node, messageId: 'list' }),
    PropertyDefinition(node) {
      // An injected list holds services, not functions.
      if (node.decorators.length === 0 && NAME.test(node.key.name) && (isList(node.typeAnnotation?.typeAnnotation) || isList(node.value))) context.report({ node, messageId: 'list' });
    },
  }),
};

// ListenerSet itself, and the container, which is an emitter of its own because it cannot inject one.
export const ignores = ['packages/util/src/events.ts', 'packages/di/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/http-socket/src/dispatcher.ts': 1,
  'packages/http/src/response-methods/sse.ts': 1,
  'packages/scheduler/src/run/RunEventHub.ts': 1,
  'packages/telemetry-otel/src/tracing.ts': 1,
};
