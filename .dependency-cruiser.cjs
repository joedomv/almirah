// The import rules. ADR 0009, OPS-39: the core imports no Area, and no Area imports another.
// HH-23: an Area cannot reach the database, not even its type; it is given `scoped(viewer)` instead.
const area = '^apps/(?:server/src|client)/areas/'

module.exports = {
  forbidden: [
    {
      name: 'core-imports-no-area',
      severity: 'error',
      from: { path: '^apps/(?:server/src|client)/core/' },
      to: { path: area },
    },
    {
      name: 'no-area-imports-another',
      severity: 'error',
      from: { path: `${area}([^/]+)/` },
      to: { path: area, pathNot: `${area}$1/` },
    },
    {
      name: 'area-never-reaches-the-database',
      severity: 'error',
      // Tests may open a throwaway database to set a scene; the code under test may not.
      from: { path: '^apps/server/src/areas/', pathNot: '\\.test\\.ts$' },
      to: { path: '^apps/server/src/core/db/(open|migrations)|better-sqlite3|^node:sqlite|^sqlite' },
    },
    {
      // The whole of the core an Area may import. None of these three gives out a database handle; a test in
      // `core/core.test.ts` checks what they hand over. Adding a module here is a decision about privacy: review it as one.
      name: 'area-imports-only-what-the-core-gives',
      severity: 'error',
      from: { path: '^apps/server/src/areas/', pathNot: '\\.test\\.ts$' },
      to: {
        path: '^apps/server/src/',
        pathNot: ['^apps/server/src/areas/', '^apps/server/src/core/(core|db/id|visibility/visibility)\\.ts$'],
      },
    },
    {
      // Test support hands out the raw database, so nothing that ships may import it.
      name: 'test-support-stays-in-tests',
      severity: 'error',
      from: { pathNot: '\\.test\\.tsx?$|(^|/)test-support\\.ts$' },
      to: { path: '(^|/)test-support\\.ts$' },
    },
    {
      // The client's API layer owns its request and answer shapes; screens use them, never the other way round.
      name: 'api-imports-no-screen',
      severity: 'error',
      from: { path: '^apps/client/core/api\\.ts$' },
      to: { path: '\\.tsx$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|\\.expo)/' },
    tsPreCompilationDeps: true, // so type-only imports count too
  },
}
