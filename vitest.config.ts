import { createRequire } from 'node:module'
import { defineConfig } from 'vitest/config'

const fromClient = createRequire(new URL('./apps/client/package.json', import.meta.url))

export default defineConfig({
  // Client screens are tested as the web build renders them, in files that ask for jsdom.
  resolve: { alias: { 'react-native': fromClient.resolve('react-native-web') } },
  test: { exclude: ['**/node_modules/**', '**/dist/**'] },
})
