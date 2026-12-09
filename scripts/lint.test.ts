import { ESLint } from 'eslint'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// Runs the real lint config over made-up code, linted as if it were a file of the repo, the way `pnpm lint` would.
const eslint = new ESLint({ cwd: join(import.meta.dirname, '..') })
const rulesBroken = async (code: string, filePath: string) =>
  (await eslint.lintText(code, { filePath }))[0]!.messages.map((message) => message.ruleId ?? message.message)

test('a promise discarded with void is a lint error: its rejection would go nowhere', async () => {
  expect(await rulesBroken('const load = async () => 1\nvoid load()\n', 'apps/client/core/api.ts')).toContain('@typescript-eslint/no-floating-promises')
}, 60_000)

test.each(['vitest.config.ts', 'eslint.config.js', '.dependency-cruiser.cjs'])('the root tooling file %s gets the same rules', async (file) => {
  expect(await rulesBroken('const load = async () => 1\nload()\n', file)).toContain('@typescript-eslint/no-floating-promises')
}, 60_000)
