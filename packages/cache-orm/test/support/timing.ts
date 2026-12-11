/** Waits until `ready()` holds; reads performance.now(), which a test that fakes Date leaves alone. */
export async function until(ready: () => boolean, limitMs = 5000): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`until: not ready after ${limitMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Runs `run` `runs` times, prints the mean in microseconds and returns it. */
export async function timeRuns(label: string, runs: number, run: (i: number) => PromiseLike<unknown>): Promise<number> {
  const started = performance.now();
  for (let i = 0; i < runs; i += 1) {
    await run(i);
  }
  const us = ((performance.now() - started) / runs) * 1000;
  console.log(`${label} x${runs}: ${us.toFixed(1)} us each`);
  return us;
}
