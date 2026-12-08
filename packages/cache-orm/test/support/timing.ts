/** Waits until `ready()` holds; reads performance.now(), which a test that fakes Date leaves alone. */
export async function until(ready: () => boolean, limitMs = 5000): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`until: not ready after ${limitMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
