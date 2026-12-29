/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// These tests need globals provided by the Node process. In jsdom's VM,
// window cannot be replaced and crypto.subtle is unavailable.
const forkTests = [
  'src/features/errors/__tests__/general-error.test.tsx',
  'src/features/task-plugins/__tests__/plugin-icon-file.test.ts',
]

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@lobehub/icons/es': path.resolve(
        __dirname,
        './node_modules/@lobehub/icons/es'
      ),
    },
  },
  test: {
    environment: 'jsdom',
    // Recycle the VM worker between files before module caches grow too large.
    vmMemoryLimit: '512MB',
    // Keep heavy jsdom suites serial on shared runners, including when the CLI
    // supplies maxWorkers. VM contexts still isolate modules and globals.
    fileParallelism: false,
    // Reuse V8 bytecode for jsdom and its dependencies across isolated forks.
    env: {
      NODE_COMPILE_CACHE:
        process.env.NODE_COMPILE_CACHE ??
        path.resolve(__dirname, 'node_modules/.cache/vitest-node'),
    },
    deps: {
      optimizer: {
        client: {
          enabled: true,
          // Bundle icon barrels once instead of evaluating thousands of modules
          // in every isolated jsdom worker. Keep the real SVG implementations.
          include: [
            '@hugeicons/core-free-icons',
            'lucide-react',
            // CodeMirror extensions rely on shared class identities; bundle
            // every entry point together so they share the same state module.
            '@codemirror/lang-javascript',
            '@codemirror/lang-markdown',
            '@codemirror/language',
            '@codemirror/state',
            '@codemirror/view',
            '@lezer/highlight',
          ],
        },
      },
    },
    server: {
      // Bun marks Zod's ESM namespace as __esModule, so Vitest's external
      // CJS interop unwraps its default export and loses the named `z` export.
      // Transform Zod through Vite to preserve both namespace and named imports.
      deps: { inline: ['zod', /@lobehub\//, /antd-style/] },
    },
    setupFiles: ['./src/test-setup.ts'],
    // Several heavy jsdom suites (channel-configuration, visual-billing-editor)
    // legitimately take >5s per test on contended CI runners; the vitest
    // default of 5000ms fails whichever of them crosses the line first. The
    // heaviest test measures ~3.2s uncontended, so 20s keeps headroom for the
    // ~4x slowdown observed on shared runners.
    testTimeout: 20000,
    clearMocks: true,
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'dom',
          // Reuse jsdom across files, with a fresh window and VM per file.
          pool: 'vmThreads',
          include: [
            'src/**/*.{test,spec}.{ts,tsx}',
            'scripts/oxlint/__tests__/*.test.ts',
          ],
          exclude: forkTests,
        },
      },
      {
        extends: true,
        test: { name: 'forks', pool: 'forks', include: forkTests },
      },
    ],
  },
})
