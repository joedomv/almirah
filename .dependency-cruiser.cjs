// The import rule (ADR 0009, OPS-39): the core imports no Area, and no Area imports another.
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
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|dist|\\.expo)/' },
    tsPreCompilationDeps: true, // so type-only imports count too
  },
}
