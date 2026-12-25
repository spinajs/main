// Imports the built @spinajs/reflection and prints which modules imported typescript or glob.
import { registerHooks } from 'node:module';

const root = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^(typescript|glob)(\/|$)/.test(specifier)) root.push({ specifier, parent: context.parentURL ?? '' });
    return nextResolve(specifier, context);
  },
});

await import('@spinajs/reflection');

console.log(`<<JSON\n${JSON.stringify({ root })}\nJSON>>`);
