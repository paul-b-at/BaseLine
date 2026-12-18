// Browser stand-in for src/git.ts, aliased in vite.config.ts (see fs.ts).
export async function listFiles(): Promise<string[]> {
  throw new Error("listFiles is not available in the browser")
}
