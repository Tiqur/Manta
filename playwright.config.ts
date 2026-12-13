import { defineConfig } from '@playwright/test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const brave = join(process.env.HOME ?? '', '.nix-profile/bin/brave')
const baseURL = 'http://127.0.0.1:4398'
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    launchOptions: {
      executablePath: process.env.MANTA_BROWSER || (existsSync(brave) ? brave : undefined),
    },
  },
  webServer: {
    url: baseURL,
    command: 'node src/server/index.ts',
    env: {
      MANTA_PORT: '4398',
      MANTA_DATA: mkdtempSync(join(tmpdir(), 'manta-browser-')),
      OPENROUTER_API_KEY: '',
    },
  },
})
