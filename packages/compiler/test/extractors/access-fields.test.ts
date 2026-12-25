import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { dependencyBases } from '../../src/dependency-bases.js';
import { extractControllerBases, extractControllers } from '../../src/extractors/controllers.js';
import { withInheritedRoutes } from '../../src/extractors/inherited-routes.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('the fields option of @Access', () => {
  const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
  const controllerIn = (file: string) => extractControllers(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith(file))!)[0];
  const routes = ['access-fields.ts', 'access-fields-shorthand.ts', 'access-fields-let.ts'].flatMap((file) => controllerIn(file).routes);
  const unreadNotes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('the fields option of @Access cannot be read')).map((d) => d.message);
  const filtered = (handler: string): boolean => routes.find((r) => r.handler === handler)!.middlewares.some((m) => m.type === 'AuthzFieldsMiddleware');

  it('records the fields middleware for a value the build cannot read', () => {
    expect(filtered('unreadable')).to.equal(true);
  });

  it('reads a constant, a shorthand constant and the literal none', () => {
    expect([filtered('constant'), filtered('shorthand'), filtered('shorthandNone'), filtered('none'), filtered('plain')]).to.deep.equal([true, true, false, false, false]);
  });

  it('reads options in a const and through satisfies', () => {
    expect([filtered('constOptions'), filtered('satisfiesOptions')]).to.deep.equal([true, true]);
  });

  it('counts options that may set fields where the build cannot read them as filtering', () => {
    expect([filtered('variable'), filtered('optionsCall'), filtered('spread'), filtered('spreadAfterNone'), filtered('computedKey')]).to.deep.equal([true, true, true, true, true]);
  });

  it('does not count an unreadable member that cannot set fields', () => {
    expect([filtered('noneAfterSpread'), filtered('resourceNone')]).to.deep.equal([false, false]);
  });

  it('reads only a const: a reassigned let counts as filtering', () => {
    expect([filtered('shorthandLet'), filtered('letOptions')]).to.deep.equal([true, true]);
  });

  it('reads a let named as a value as unread, not as its first initializer', () => {
    expect(filtered('letValue')).to.equal(true);
  });

  it('notes each fields it cannot read once, at the options', () => {
    const note = (options: string) => `the fields option of @Access cannot be read (${options}): recorded as filtering, AUTHZ008 does not check this route`;
    expect(unreadNotes).to.deep.equal(
      ['{ fields: MODE }', 'UNREAD_OPTIONS', '{ ...UNREAD_OPTIONS }', "{ fields: 'none', ...SHARED }", "{ [KEY]: 'none' }", 'optionsOf()', '{ fields }', 'OPTIONS', '{ fields: fields }'].map(note),
    );
  });
});

describe('spread arguments of @Access', () => {
  const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
  const controllers = extractControllers(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith('access-fields-spread.ts'))!);
  const routes = controllers[0].routes;
  const route = (handler: string) => routes.find((r) => r.handler === handler)!;
  const filtered = (handler: string): boolean => route(handler).middlewares.some((m) => m.type === 'AuthzFieldsMiddleware');

  it('reads a const tuple spread as its permission and options', () => {
    expect([route('tuple').access, filtered('tuple')]).to.deep.equal([['doc:update'], true]);
    expect(route('tuple').policies).to.deep.equal([[{ type: 'AccessPolicy', options: ['route'] }, { type: 'OwnerPolicy', options: [] }]]);
    expect([route('plainTuple').access, filtered('plainTuple')]).to.deep.equal([['doc:read'], false]);
  });

  it('keeps the rule of a spread it cannot read, with no permissions and as filtering', () => {
    expect([route('unread').access, filtered('unread')]).to.deep.equal([[], true]);
    expect(route('unread').policies).to.deep.equal([[{ type: 'AccessPolicy', options: ['route'] }]]);
  });

  it('keeps the rule of a class-level spread it cannot read, with no permissions and as filtering', () => {
    const cls = controllers.find((c) => c.className === 'UnreadClassController')!;
    expect([cls.access, cls.middlewares.some((m) => m.type === 'AuthzFieldsMiddleware')]).to.deep.equal([[], true]);
  });

  it('keeps a literal permission written before an unread spread', () => {
    expect([route('mixed').access, filtered('mixed')]).to.deep.equal([['doc:read'], true]);
  });

  it('notes each unread spread once, at the spread, and never writes undefined', () => {
    const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.source?.file.endsWith('access-fields-spread.ts')).map((d) => [d.message, d.source?.line]);
    expect(notes).to.deep.equal([
      ['the arguments of @Access cannot be read (...UNREAD_ARGS): recorded with unread permissions and as filtering, AUTHZ008 does not check this route', 16],
      ['an argument of @Access cannot be read (...UNREAD_OPTIONS): recorded as filtering, AUTHZ008 does not check this route', 17],
      ['the arguments of @Access cannot be read (...UNREAD_ARGS): recorded with unread permissions and as filtering, AUTHZ008 does not check this route', 20],
    ]);
    expect(routes.flatMap((r) => r.access ?? [])).to.not.include('undefined');
  });
});

describe('a guard argument the build cannot read', () => {
  it('is noted once, also on a route that a subclass redeclares', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
    const file = unit.sourceFiles.find((f) => f.fileName.endsWith('access-notes.ts'))!;
    withInheritedRoutes([...extractControllers(ctx, file), ...extractControllerBases(ctx, file)], ctx, dependencyBases(ctx));
    const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001').map((d) => d.source?.line);
    expect(notes.sort()).to.deep.equal([12, 15, 16]);
  });
});
