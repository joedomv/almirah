import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const root = join(import.meta.dirname, '..')
const depcruise = join(root, 'node_modules/.bin/depcruise')

// Runs the real rule file over a made-up tree, the way CI runs it over `apps`.
const check = (fixture: string) =>
  spawnSync(depcruise, ['--config', join(root, '.dependency-cruiser.cjs'), 'apps'], {
    cwd: join(import.meta.dirname, 'fixtures', fixture),
    encoding: 'utf8',
  })

test('the import rule fails when the core imports an Area (OPS-39)', () => {
  const run = check('core-imports-area')
  expect(run.status).not.toBe(0)
  expect(run.stdout).toContain('core-imports-no-area')
})

test('the import rule fails when an Area imports another, even for a type (OPS-39)', () => {
  const run = check('area-imports-area')
  expect(run.status).not.toBe(0)
  expect(run.stdout).toContain('no-area-imports-another')
})

test('the import rule fails when an Area imports the database, even for a type (HH-23)', () => {
  const run = check('area-reaches-database')
  expect(run.status).not.toBe(0)
  expect(run.stdout).toContain('area-never-reaches-the-database')
})

test('the import rule passes when an Area imports the core and itself', () => {
  expect(check('allowed').status).toBe(0)
})
