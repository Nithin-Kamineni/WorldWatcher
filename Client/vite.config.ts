/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // `npm test`. Pure logic only, so plain node - no DOM. Test files sit next to the module
  // they cover and are type-checked by tsconfig.app.json like any other source file.
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
