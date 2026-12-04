import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSSyncVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';

const WASM_PAGE_BYTES = 65_536;
// The INITIAL_MEMORY the 0.32 release variants are built with; a smaller memory fails to load.
const INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;

export interface QuickJsModuleOptions {
  maxMemoryBytes: number;
  /** Workers cannot compile WASM from bytes at runtime and must pass the bundled module. */
  wasmModule?: WebAssembly.Module;
}

// The variant packages ship CommonJS typings for their ESM entry, so under NodeNext TypeScript
// types a default import as the module object while Node hands over the variant itself.
export type ImportedSyncVariant = QuickJSSyncVariant | { default: QuickJSSyncVariant };

export interface LoadedQuickJs {
  quickjs: QuickJSWASMModule;
  memory: WebAssembly.Memory;
}

// runtime.setMemoryLimit() is not enforced by the 0.32 WASM builds: without malloc_usable_size
// QuickJS counts every allocation as 8 bytes. The maximum of the WebAssembly memory is the cap
// that holds; code that hits it gets a catchable "out of memory" error.
// The memory starts at its maximum because 0.32 breaks when it grows during a call:
// executePendingJobs reads its out-pointer through a typed array made before the call, which
// growth detaches, and then creates a stray context that aborts the next runtime.dispose().
export async function loadQuickJs(variant: ImportedSyncVariant, options: QuickJsModuleOptions): Promise<LoadedQuickJs> {
  const { maxMemoryBytes } = options;
  if (maxMemoryBytes < INITIAL_MEMORY_BYTES || maxMemoryBytes % WASM_PAGE_BYTES !== 0) {
    throw new RangeError(`maxMemoryBytes must be a multiple of 64 KiB and at least ${INITIAL_MEMORY_BYTES} bytes`);
  }
  const pages = maxMemoryBytes / WASM_PAGE_BYTES;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages });
  const quickjs = await newQuickJSWASMModuleFromVariant(
    newVariant('default' in variant ? variant.default : variant, { wasmMemory: memory, ...(options.wasmModule === undefined ? {} : { wasmModule: options.wasmModule }) }),
  );
  return { quickjs, memory };
}
