import { createProgramFromTsconfig, type LoadedProgram } from '../../src/program.js';

const programs = new Map<string, LoadedProgram>();

/**
 * One program per fixture for every suite. Mocha runs all `describe` bodies before the first test, so programs built
 * there are in memory together, and one of them takes up to 165 MB.
 */
export function fixtureProgram(fixture: string): LoadedProgram {
  let loaded = programs.get(fixture);
  if (loaded === undefined) {
    loaded = createProgramFromTsconfig(`test/fixtures/${fixture}/tsconfig.json`);
    programs.set(fixture, loaded);
  }
  return loaded;
}
