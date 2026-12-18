// Browser stand-in for node:path, aliased in vite.config.ts (see fs.ts).
export function join(...parts: string[]): string {
  return parts.join("/")
}
