import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.png'],
      workbox: {
        cleanupOutdatedCaches: true,
        navigateFallbackDenylist: [/^\/assets\//, /^\/api\//, /^\/__\/auth\//],
        // Precache only the core shell + essential shared vendor bundles so initial mobile load
        // does not eagerly download unvisited lazy route chunks or Firebase auth SDK.
        globPatterns: [
          'index.html',
          'manifest.webmanifest',
          'favicon.png',
          'assets/index-*.{js,css}',
          'assets/vendor-react-*.js',
          'assets/vendor-ui-*.js',
          'assets/vendor-socket-*.js'
        ],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/.*\.(?:js|css)$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'app-route-chunks',
              cacheableResponse: {
                statuses: [200]
              },
              expiration: {
                maxEntries: 80,
                maxAgeSeconds: 7 * 24 * 60 * 60
              }
            }
          }
        ]
      },
      manifest: {
        name: 'Auction Arena',
        short_name: 'Auction',
        description: 'Interactive IPL Mock Auction Platform',
        start_url: '/',
        theme_color: '#2563eb', // auction-primary
        background_color: '#ffffff',
        display: 'standalone',
        icons: [
          {
            src: 'favicon.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'favicon.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'favicon.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      }
    })
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/');
          if (!normalizedId.includes('/node_modules/')) return undefined;
          if (normalizedId.includes('/node_modules/firebase') || normalizedId.includes('/node_modules/@firebase')) {
            return 'vendor-firebase';
          }
          if (normalizedId.includes('/node_modules/socket.io-client') || normalizedId.includes('/node_modules/engine.io-client')) {
            return 'vendor-socket';
          }
          if (
            normalizedId.includes('/node_modules/react/') ||
            normalizedId.includes('/node_modules/react-dom/') ||
            normalizedId.includes('/node_modules/react-router-dom/') ||
            normalizedId.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (
            normalizedId.includes('/node_modules/lucide-react/') ||
            normalizedId.includes('/node_modules/axios/') ||
            normalizedId.includes('/node_modules/react-hot-toast/')
          ) {
            return 'vendor-ui';
          }
          return undefined;
        }
      }
    }
  }
})
