// Fails the image build unless every package the server-only install resolved, at its version and with its integrity,
// is one the repo's lockfile already names: the narrowed workspace may leave packages out, never pick new ones.
// Usage: node same-versions.mjs <the repo's pnpm-lock.yaml> <the one the server-only install wrote>
import { readFileSync } from 'node:fs'

/** `name@version integrity` for every entry of every `packages:` section in a lockfile. */
const resolved = (file) => {
  const found = new Set()
  let inPackages = false
  let entry
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (/^\S/.test(line)) inPackages = line === 'packages:'
    else if (inPackages && /^ {2}\S.*:$/.test(line)) entry = line.trim().slice(0, -1).replace(/^'|'$/g, '')
    else if (inPackages && entry && line.startsWith('    resolution: ')) found.add(`${entry} ${line.trim()}`)
  }
  return found
}

const [full, narrowed] = process.argv.slice(2).map(resolved)
const added = [...narrowed].filter((entry) => !full.has(entry))
if (narrowed.size === 0 || added.length) {
  console.error(`The server-only install resolved packages the lockfile does not name. Run pnpm install and commit pnpm-lock.yaml:\n${added.join('\n')}`)
  process.exit(1)
}
console.log(`${narrowed.size} packages, every one as the lockfile names it.`)
