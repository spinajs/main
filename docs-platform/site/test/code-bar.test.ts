import { expect, it } from 'vitest';
import { isCommand } from '../src/markdown/code-bar.ts';

const commands = (...lines: string[]): string[] => lines.filter((_, index) => isCommand(lines, index));

it('finds the commands between comments and blank lines', () => {
  expect(commands('cd my-app', '', '# in a second terminal', 'APP_ENV=test npm test   # all of them')).toEqual(['cd my-app', 'APP_ENV=test npm test   # all of them']);
});

it('leaves out the lines that go on with a command', () => {
  expect(commands('DB=postgres \\', 'npm test', 'cat a.txt |', 'sort', "curl -d '{", '  "a": 1', "}' localhost", 'ls')).toEqual(['DB=postgres \\', 'cat a.txt |', "curl -d '{", 'ls']);
  expect(commands('if [ $? -eq 2 ]; then', '  exit 2', 'elif [ $? -eq 3 ]; then', '  exit 3', 'fi', 'ls')).toEqual(['if [ $? -eq 2 ]; then', 'ls']);
});
