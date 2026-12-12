// Fails when a tracked file holds anything shaped like a real account number, PAN or token (OPS-39).
// Run: node scripts/secrets-scan.ts
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Hit {
  kind: 'PAN' | 'account number' | 'token'
  line: number
  match: string
}

const patterns: [Hit['kind'], RegExp][] = [
  ['PAN', /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g],
  // Indian account and card numbers are 9 to 18 digits. Not inside a hex id or hash.
  ['account number', /(?<![0-9a-fA-F-])\d{9,18}(?![0-9a-fA-F-])/g],
  [
    'token',
    new RegExp(
      [
        'ya29\\.[\\w-]{10,}', // Google access token
        '1//0[\\w-]{20,}', // Google refresh token
        'AIza[\\w-]{35}', // Google API key
        'gh[pousr]_[A-Za-z0-9]{20,}',
        'github_pat_\\w{20,}',
        '\\bsk-[\\w-]{20,}', // LLM provider keys
        'AKIA[0-9A-Z]{16}',
        'tskey-[\\w-]{10,}', // Tailscale
        'xox[abpr]-[\\w-]{10,}', // Slack
        'eyJ[\\w-]{10,}\\.eyJ[\\w-]{10,}', // JSON web token
        '-----BEGIN [A-Z ]*PRIVATE KEY-----',
      ].join('|'),
      'g',
    ),
  ],
]

/** `allowed` holds made-up values that may appear, from `scripts/secrets-scan-allow.txt`. */
export function findSecrets(text: string, allowed: Set<string> = new Set()): Hit[] {
  const hits: Hit[] = []
  text.split('\n').forEach((content, index) => {
    for (const [kind, pattern] of patterns) {
      for (const [match] of content.matchAll(pattern)) {
        if (!allowed.has(match)) hits.push({ kind, line: index + 1, match })
      }
    }
  })
  return hits
}

// Generated files: lockfile hashes and the licence text are not ours to scan.
const skipped = new Set(['pnpm-lock.yaml', 'LICENSE', 'scripts/secrets-scan-allow.txt'])

if (import.meta.main) {
  const root = join(import.meta.dirname, '..')
  const allowed = new Set(
    readFileSync(join(import.meta.dirname, 'secrets-scan-allow.txt'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  )
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  let count = 0
  for (const file of files) {
    if (skipped.has(file)) continue
    const text = readFileSync(join(root, file), 'utf8')
    if (text.includes('\0')) continue // binary
    for (const hit of findSecrets(text, allowed)) {
      count++
      // Print the place, never the value: CI logs are public.
      console.error(`${file}:${hit.line}: looks like a real ${hit.kind}`)
    }
  }
  if (count > 0) {
    console.error(`\n${count} found. Replace each with a made-up value; if it already is one, add it to scripts/secrets-scan-allow.txt.`)
    process.exit(1)
  }
  console.log(`secrets scan: ${files.length} files clean`)
}
