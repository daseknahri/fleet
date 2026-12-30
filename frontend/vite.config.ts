import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { createHtmlPlugin } from 'vite-plugin-html'
import babelPlugin from '@rolldown/plugin-babel'
import { brandAssetPlan, missingBrandEnv, resolveBrand, ZHO_BRAND_ASSETS } from './src/config/brandCore'
import { buildHreflangLinkTags, buildLocalBusinessJsonLd, buildRobotsTxt, buildSitemapXml, robotsIndexable } from './src/config/seoCore'
import { buildStorefrontManifest } from './src/config/manifestCore'

// https://vitejs.dev/config/
export default ({ mode }: { mode: string }) => {
  process.env = { ...process.env, ...loadEnv(mode, process.cwd(), '') }

  // Storefront identity is env-driven (brandCore.ts): a production
  // build without the client's VITE_BC_BRAND_* values must fail here,
  // never publish the previous client's name/phone/logo by default.
  // Current-client (ZHO) example values: frontend/.env.example.
  // New agencies: scripts/provision-client.mjs writes the full set.
  if (mode === 'production') {
    const missing = missingBrandEnv(process.env)
    if (missing.length > 0) {
      throw new Error(
        `Missing storefront brand env for production build: ${missing.join(', ')}. `
        + 'Set every VITE_BC_BRAND_* value for THIS client (see frontend/.env.example '
        + 'for the current-client example, or generate a pack with scripts/provision-client.mjs).',
      )
    }
  }
  const brand = resolveBrand(process.env)

  // R31 (gap-hunt #7): brand asset files are build-time gated. The
  // first client's files live in brand-assets/zho/ (outside
  // public/, so they no longer ship in every copy) and are emitted
  // only for that client's build; a non-ZHO build referencing them,
  // or a local logo/banner/OG path with no shipped file, fails loud
  // in production instead of publishing another client's identity
  // or a broken image. robots.txt/sitemap.xml are generated from
  // the brand site URL (seoCore.ts) - the old static allow-all
  // robots with no sitemap is gone.
  const assetPlan = brandAssetPlan(brand, (publicPath) => fs.existsSync(path.resolve(__dirname, 'public', `.${publicPath}`)))
  if (mode === 'production' && assetPlan.errors.length > 0) {
    throw new Error(`Storefront brand asset env is not shippable: ${assetPlan.errors.join('; ')}`)
  }
  const indexable = robotsIndexable(process.env)
  const robotsTxt = buildRobotsTxt(brand.siteUrl, indexable)
  // R32 (gap-hunt #3): AutoRental JSON-LD from the brand env,
  // injected into the shell beside the OG tags. Omitted when
  // indexing is held back (seoCore.ts honest-fields rule).
  const brandJsonLd = buildLocalBusinessJsonLd(brand, indexable)
  // R33 (gap-hunt #6): home hreflang alternates in the shell;
  // App.tsx keeps canonical/alternates current per route.
  const brandHreflangLinks = buildHreflangLinkTags(brand.siteUrl, '/', indexable)
  const sitemapXml = buildSitemapXml(brand.siteUrl)
  // R35 (gap-hunt #3): brand-templated storefront manifest,
  // generated like robots/sitemap (manifestCore.ts) - the
  // storefront shipped none before.
  const manifestJson = JSON.stringify(buildStorefrontManifest(brand))
  const brandSeoPlugin: Plugin = {
    name: 'ga-brand-assets-seo',
    generateBundle() {
      const emit = (fileName: string, source: string | Buffer) => {
        this.emitFile({ type: 'asset', fileName, source })
      }
      for (const publicPath of assetPlan.emit) {
        emit(publicPath.replace(/^\//, ''), fs.readFileSync(path.resolve(__dirname, ZHO_BRAND_ASSETS[publicPath])))
      }
      emit('robots.txt', robotsTxt)
      emit('sitemap.xml', sitemapXml)
      emit('manifest.json', manifestJson)
    },
    configureServer(server) {
      // Dev parity: serve the generated files (and gated assets)
      // exactly as the production build emits them.
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0]
        if (url === '/robots.txt' || url === '/sitemap.xml' || url === '/manifest.json') {
          res.setHeader('Content-Type', url.endsWith('.txt') ? 'text/plain; charset=utf-8' : url.endsWith('.json') ? 'application/manifest+json; charset=utf-8' : 'application/xml; charset=utf-8')
          res.end(url === '/robots.txt' ? robotsTxt : url === '/manifest.json' ? manifestJson : sitemapXml)
          return
        }
        if (assetPlan.emit.includes(url)) {
          res.end(fs.readFileSync(path.resolve(__dirname, ZHO_BRAND_ASSETS[url])))
          return
        }
        next()
      })
    },
  }
  const ogImage = brand.ogImageSrc
    ? (/^https?:\/\//.test(brand.ogImageSrc) ? brand.ogImageSrc : `${brand.siteUrl}${brand.ogImageSrc}`)
    : ''

  return defineConfig({
    plugins: [
      brandSeoPlugin,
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
            WEBSITE_NAME: brand.name,
            BRAND_NAME: brand.name,
            BRAND_TITLE: `${brand.name} \u2014 ${brand.taglineFr}`,
            BRAND_DESCRIPTION: brand.descriptionFr,
            BRAND_TWITTER_DESCRIPTION: brand.twitterDescriptionFr,
            BRAND_SITE_URL: brand.siteUrl,
            BRAND_OG_IMAGE: ogImage,
            BRAND_LOGO_SRC: brand.logoSrc,
            BRAND_BANNER_SRC: brand.bannerSrc,
            BRAND_JSON_LD: brandJsonLd,
            BRAND_HREFLANG_LINKS: brandHreflangLinks,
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
        ':reactjs-social-login': path.resolve(__dirname, '../packages/reactjs-social-login'),
      },
    },

    server: {
      host: '0.0.0.0',
      port: Number.parseInt(process.env.VITE_PORT || '3002', 10),
      watch: {
        usePolling: true,
        interval: 500,
      },
      hmr: {
        protocol: 'ws',
        host: process.env.VITE_HMR_HOST || 'localhost',
        port: Number.parseInt(process.env.VITE_HMR_PORT || '8080', 10),
        clientPort: Number.parseInt(process.env.VITE_HMR_CLIENT_PORT || '8080', 10),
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
