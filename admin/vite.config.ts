import path from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { createHtmlPlugin } from 'vite-plugin-html'
import babelPlugin from '@rolldown/plugin-babel'
import { buildAdminManifest, resolveAdminBrandName } from './src/config/manifestCore'

// https://vitejs.dev/config/
export default ({ mode }: { mode: string }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd(), '') }

  // R35 (gap-hunt #3): brand-templated admin manifest,
  // generated at build like the storefront robots/sitemap.
  // The static public/manifest.json named the platform in
  // every copy; the name now follows VITE_BC_WEBSITE_NAME
  // (provision writes the agency brand there), same source as
  // the shell title below. deploy-verify asserts it.
  const brandName = resolveAdminBrandName(process.env)
  const manifestJson = JSON.stringify(buildAdminManifest(brandName))
  const manifestPlugin: Plugin = {
    name: 'ga-admin-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: manifestJson })
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url || '').split('?')[0] === '/manifest.json') {
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8')
          res.end(manifestJson)
          return
        }
        next()
      })
    },
  }

  return defineConfig({
    plugins: [
      manifestPlugin,
      react(),
      babelPlugin({
        plugins: [
          ['@babel/plugin-transform-runtime']
        ],
        presets: [
          reactCompilerPreset()
        ],
      }),
      createHtmlPlugin({
        inject: {
          data: {
            WEBSITE_NAME: brandName,
          },
        },
      }),
    ],

    resolve: {
      preserveSymlinks: true,
      alias: {
        'react': path.resolve(__dirname, 'node_modules/react'),
        'react-dom': path.resolve(__dirname, 'node_modules/react-dom'),
        'axios': path.resolve(__dirname, 'node_modules/axios'),

        '@': path.resolve(__dirname, './src'),
        ':bookcars-types': path.resolve(__dirname, '../packages/bookcars-types'),
        ':bookcars-helper': path.resolve(__dirname, '../packages/bookcars-helper'),
        ':disable-react-devtools': path.resolve(__dirname, '../packages/disable-react-devtools'),
        ':currency-converter': path.resolve(__dirname, '../packages/currency-converter'),
      },
    },

    server: {
      host: '0.0.0.0',
      port: Number.parseInt(process.env.VITE_PORT || '3001', 10),
      watch: {
        usePolling: true,
        interval: 500,
      },
      hmr: {
        protocol: 'ws',
        host: process.env.VITE_HMR_HOST || 'localhost',
        // Default to the server port: a stack on VITE_PORT=3301
        // otherwise dials ws://localhost:3001 and HMR never opens
        // (console WebSocket errors, 28 Dec 2026). Explicit
        // VITE_HMR_PORT / VITE_HMR_CLIENT_PORT still win (docker).
        port: Number.parseInt(process.env.VITE_HMR_PORT || process.env.VITE_PORT || '3001', 10),
        clientPort: Number.parseInt(process.env.VITE_HMR_CLIENT_PORT || process.env.VITE_PORT || '3001', 10),
      },
    },
    build: {
      outDir: 'build', // Output directory
      target: 'esnext', // Use esnext to ensure the best performance
      modulePreload: true, // Keep modulePreload enabled to ensure the best performance
      sourcemap: false, // Disable sourcemaps in production
      cssCodeSplit: true,
      cssMinify: 'lightningcss', // Vite 8 default, explicit: esbuild is NOT in the Vite 8 tree
      // (cssMinify 'esbuild' fails deterministically). The 25 Dec Docker failure was
      // npm ci silently skipping the optional lightningcss-linux-x64-musl package on a
      // network flake (next attempt: ECONNRESET); the Dockerfile now retries fetches and
      // fails loud right after npm ci if the native package is missing, so a flake is a
      // clear early build failure (prod untouched, redeploy) instead of unminified CSS.

      // Minification settings (Use terser for minification with aggressive settings)
      minify: 'terser', // Can also use 'esbuild' which is faster but less optimized
      terserOptions: {
        compress: {
          drop_console: false, // Keep console.* calls
          drop_debugger: true, // Removes debugger statements
          dead_code: true, // Removes unreachable code
          passes: 3, // Number of compression passes
          unsafe_math: true, // Optimize math expressions
          conditionals: true, // Optimize if-s and conditional expressions
          sequences: true, // Join consecutive simple statements using the comma operator
          booleans: true, // various optimizations for boolean context
          unused: true, // Drop unreferenced functions and variables
          if_return: true, // Optimizations for if/return and if/continue
          join_vars: true, // Join consecutive var statements
        },
        format: {
          comments: false, // Remove comments
        },
        mangle: {
          properties: false, // Don't rename properties (safer)
        },
      },

      // Control chunk size
      chunkSizeWarningLimit: 1000, // Warn if a chunk exceeds 1000kb

      // Chunk splitting strategy
      rolldownOptions: {
        treeshake: true, // Enable Tree Shaking: Ensure unused code is removed by leveraging ES modules and proper imports
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor',
                test: /[\\/]node_modules[\\/](react|react-dom)[\\/]/,
                priority: 10,
              },
                 {
                name: 'router',
                test: /[\\/]node_modules[\\/]react-router(-dom)?[\\/]/,
                priority: 20,
                minSize: 0,
              },
            ],
          },
          // Generate chunk names
          assetFileNames: 'assets/[name]-[hash][extname]',
          chunkFileNames: 'chunks/[name]-[hash].js',
          entryFileNames: 'entries/[name]-[hash].js',
        },
      },
      assetsInlineLimit: 8192, // This reduces the number of small chunk files
    },
  })
}
