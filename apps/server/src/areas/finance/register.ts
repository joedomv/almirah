import type { Core } from '../../core/core.ts'
import { capturing } from './proposed.ts'
import { routes } from './routes.ts'
import { tables } from './schema/tables.ts'

export { migrations } from './schema/migrations.ts'

/** The Finance Area's one entry (ADR 0009): declares its tables and its rules, and returns its routes, mounted at `/api/finance`. */
export function register(core: Core) {
  core.declare(tables)
  core.captures(capturing)
  return routes(core)
}
