/**
 * Jest stub for `.wasm` module imports.
 * In Cloudflare Pages Functions, Wrangler bundles `.wasm` imports as precompiled
 * `WebAssembly.Module` instances. In Jest/Node, this stub returns `null` so
 * `ensureWasmInitialized` falls back to loading and compiling the `.wasm`
 * binary from `node_modules` via `node:fs`.
 */
const wasmStub: WebAssembly.Module | null = null;
export default wasmStub;
