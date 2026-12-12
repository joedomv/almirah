// The linter (`pnpm lint`, part of `pnpm check`). Type-aware rules for the mistakes the type checker lets through:
// promises nobody waits for or that a void callback drops, casts that claim more than the value proves, and effects
// that miss what they depend on. Where a rule is wrong for one line, disable it on that line with a one-line reason.
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/node_modules/', '**/dist/', '**/.expo/', 'scripts/fixtures/'] },
  {
    // The root tooling files and the Docker build's script are typed through the root tsconfig.json.
    files: ['apps/**/*.{ts,tsx}', 'scripts/**/*.ts', '*.{ts,js,cjs}', '.dependency-cruiser.cjs', 'docker/*.mjs'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { '@typescript-eslint': tseslint.plugin, 'react-hooks': reactHooks },
    rules: {
      // A promise discarded with `void` still counts: its rejection would go nowhere. Handle it, or await it.
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
)
