import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { marketAPI } from './server/api.mjs'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'source-api',
      configureServer(server) {
        // Serve the same API as the Node server and build companion downloads on demand.
        process.env.SOURCE_DEV = '1'
        server.middlewares.use((req, res, next) => {
          void marketAPI(req, res, next)
        })
      },
    },
  ],
  server: { port: 5173 },
  build: {
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Separate the exchange client, React runtime and vault cryptography for caching.
          groups: [
            { name: 'exchange-client', test: /node_modules.*@supabase/ },
            { name: 'view-runtime', test: /node_modules.*(?:react-dom|scheduler|\/react\/)/ },
            { name: 'vault-primitives', test: /node_modules.*@noble/ },
          ],
        },
      },
    },
  },
})
