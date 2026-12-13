import { defineConfig } from 'vite'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  root: 'src/client',
  plugins: [tailwind()],
  build: { outDir: '../../dist', emptyOutDir: true },
})
