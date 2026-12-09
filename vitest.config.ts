import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Screens are tested as the web build renders them.
  resolve: { alias: { 'react-native': 'react-native-web' } },
  test: { server: { deps: { inline: ['react-native-web'] } } },
})
