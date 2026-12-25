import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractCommands } from '../../src/extractors/commands.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('extractCommands', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-basic/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('command.ts'))!;

  it('positional and object forms, options and arguments', () => {
    expect(extractCommands(ctx, file)).to.deep.equal([
      {
        name: 'basic:hello',
        className: 'HelloCommand',
        description: 'Say hello',
        options: [{ flags: '-l, --loud', description: 'Shout' }],
        arguments: [{ name: 'name', description: 'Who to greet' }],
        source: { file: 'src/command.ts', line: 3, col: 1, package: 'pkg-basic' },
      },
      {
        name: 'basic:bye',
        className: 'ByeCommand',
        description: 'Say bye',
        options: [],
        arguments: [],
        parent: 'basic:hello',
        source: { file: 'src/command.ts', line: 8, col: 1, package: 'pkg-basic' },
      },
    ]);
  });

  it('notes an option or argument it cannot read once', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const unitCtx = createContext(unit, 'unit', 'test/fixtures/unit');
    const [command] = extractCommands(unitCtx, unit.sourceFiles.find((f) => f.fileName.endsWith('command-options.ts'))!);
    expect(command.options).to.deep.equal([{ flags: '' }]);
    expect(command.arguments).to.deep.equal([{ name: '' }, { name: 'folder', description: 'Where to look' }]);
    expect(unitCtx.diagnostics.map((d) => [d.code, d.source?.line])).to.deep.equal([['CMP001', 6], ['CMP001', 7]]);
  });
});
