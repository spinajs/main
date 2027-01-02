const PATH_FUNCTIONS = /^(resolve|normalize|join|relative|realpath|realpathSync|resolvePath)$/;

/** The path function a value comes from, also through one variable. */
const pathFunction = (context, node) => {
  const variable = node.type === 'Identifier' && context.sourceCode.getScope(node).references.find((r) => r.identifier === node)?.resolved;
  let value = variable ? variable.defs[0]?.node.init : node;
  if (value?.type === 'AwaitExpression') value = value.argument;
  if (value?.type !== 'CallExpression') return undefined;
  const { callee } = value;
  // `parts.join('.')` is no path
  const ofPath = callee.type === 'Identifier' || callee.property?.name === 'resolvePath' || /^(path|posix|win32)$/.test(callee.object?.name);
  const name = callee.name ?? callee.property?.name;
  return ofPath && PATH_FUNCTIONS.test(name) ? name : undefined;
};

/** `startsWith()` takes the sibling `/data-old` for a part of `/data`, and the folder `..data` for a way out. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { prefix: 'startsWith() compares letters, not folders. Take `relative(folder, path)` of node:path: the path is outside when its first part, `split(sep)[0]`, is `..`, or when it is absolute.' },
  },
  create: (context) => ({
    'CallExpression[callee.property.name="startsWith"][arguments.length=1]'(node) {
      const [prefix] = node.arguments;
      const subject = pathFunction(context, node.callee.object);
      // `root + sep` ends at a folder, so only a whole path is a prefix to report
      const wrong = prefix.type === 'Literal' ? prefix.value === '..' && subject === 'relative' : /^(Identifier|MemberExpression|CallExpression)$/.test(prefix.type) && (subject || pathFunction(context, prefix));
      if (wrong) context.report({ node, messageId: 'prefix' });
    },
  }),
};

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/compiler/src/context.ts': 1,
  'packages/compiler/src/extractors/declared-dirs.ts': 1,
  'packages/compiler/src/program.ts': 1,
  'packages/http/src/response-methods/file.ts': 1,
};
