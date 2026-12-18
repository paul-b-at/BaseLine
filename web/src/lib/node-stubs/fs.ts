// Browser stand-in for node:fs, aliased in vite.config.ts. Only ../../src/rules.ts imports it,
// and only for loadSources(), which the page never calls: the scanner works on pasted text.
export function readFileSync(): never {
  throw new Error("readFileSync is not available in the browser")
}
