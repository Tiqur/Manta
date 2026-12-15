import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const brave = join(process.env.HOME ?? '', '.nix-profile/bin/brave')

/**
 * Opt-in visual review, separate from tests/e2e so `test:e2e` stays fast.
 * The spec boots its own fixture server and writes screenshots/.
 */
export default defineConfig({
  testDir: 'tests/visual',
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    launchOptions: {
      executablePath: process.env.MANTA_BROWSER || (existsSync(brave) ? brave : undefined),
    },
  },
})
