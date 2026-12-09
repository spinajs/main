/**
 * Random programs of 4-10 three-parameter functions that call each other in cycles and register some parameters as
 * configuration schemas. With `paths`, parameters are read as `x.s` and passed as `{ s: x }`, the shapes that build
 * longer paths around a cycle.
 */
export function forwarderPrograms(count: number, seed: number, paths: boolean): Array<{ name: string; text: string }> {
  let state = seed;
  const rnd = (): number => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)];
  const params = ['a', 'b', 'c'] as const;
  const regArg = (): string => (paths && rnd() < 0.4 ? `${pick(params)}.s` : pick(params));
  const callArg = (): string => {
    if (!paths) return pick(params);
    const r = rnd();
    return r < 0.6 ? pick(params) : r < 0.8 ? `{ s: ${pick(params)} }` : `${pick(params)}.s`;
  };
  const type = paths ? 'any' : 'object';
  const programs: Array<{ name: string; text: string }> = [];
  for (let n = 0; n < count; n++) {
    const k = 4 + Math.floor(rnd() * 7);
    let body = '';
    for (let i = 0; i < k; i++) {
      body += `export function f${i}(a: ${type}, b: ${type}, c: ${type}): void {\n`;
      const statements = 1 + Math.floor(rnd() * 4);
      for (let j = 0; j < statements; j++) {
        if (rnd() < 0.3) body += `  registerConfigurationSchema(${regArg()});\n`;
        else body += `  if (Math.random() > 1) f${Math.floor(rnd() * k)}(${callArg()}, ${callArg()}, ${callArg()});\n`;
      }
      body += '  void a; void b; void c;\n}\n\n';
    }
    let caller = 'export function caller(): void {\n';
    for (let i = 0; i < k; i++) {
      caller += paths ? `  f${i}({ n: 1, s: { n: 4 } }, { n: 2, s: { n: 5 } }, { n: 3, s: { n: 6 } });\n` : `  f${i}({ n: 1 }, { n: 2 }, { n: 3 });\n`;
    }
    caller += '}\n\n';
    const head = 'declare function registerConfigurationSchema(schema: object): void;\n\n';
    programs.push({ name: `rand${n}.ts`, text: head + (n % 2 ? caller + body : body + caller) });
  }
  return programs;
}
