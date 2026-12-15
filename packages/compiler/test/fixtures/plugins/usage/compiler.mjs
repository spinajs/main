import { defineCompilerPlugin, ts } from '@spinajs/compiler-api';

// Writes one config usage per exported class, named after the class, and reports what it read of the engine's services.
export default defineCompilerPlugin({
  name: '@fixture/usage',
  writes: ['configUsages'],
  reads: ['services'],
  analyze(ctx) {
    ctx.info('FIX001', `services read: ${ctx.sections.services?.length ?? 'none'}`);
    const classes = ctx.sourceFiles.flatMap((file) => file.statements.filter(ts.isClassDeclaration));
    return { configUsages: classes.map((cls) => ({ path: `fixture.${cls.name?.text ?? ''}`, source: ctx.sourceRef(cls) })) };
  },
});
