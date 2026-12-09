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
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|\\.expo)/' },
    tsPreCompilationDeps: true, // so type-only imports count too
  },
}
