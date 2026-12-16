// @ts-nocheck -- Service Worker globals (self, caches, clients) are provided by the SW runtime, not bundled
// sw.js – Service Worker (offline-first)
/**
 * Business Logic: Enables the List&GO PWA to work offline by caching static assets.
 * Uses Stale-While-Revalidate for the app shell (HTML, CSS, JS) so updates
 * are picked up automatically on next page load, and
 * Network-First for API calls. On install, precaches all shell assets.
 * Bumps CACHE_VERSION to invalidate old caches on deploy.
 */

const CACHE_VERSION = 'listandgo-shell-v6';
const ASSETS = [
  // ---- Root ----
  '/',
  '/index.html',
  '/manifest.webmanifest',

  // ---- CSS ----
  '/css/variables.css',
  '/css/base.css',
  '/css/layout.css',
  '/css/components/auth-sheets.css',
  '/css/components/badge.css',
  '/css/components/bottom-sheet.css',
  '/css/components/category-section.css',
  '/css/components/confirm-dialog.css',
  '/css/components/content-dialog.css',
  '/css/components/fab.css',
  '/css/components/grocery-row.css',
  '/css/components/inputs.css',
  '/css/components/item-editor.css',
  '/css/components/item-row.css',
  '/css/components/items-library.css',
  '/css/components/meal-plan-card.css',
  '/css/components/pill.css',
  '/css/components/recipe-card.css',
  '/css/components/recipe-detail.css',
  '/css/components/recipe-details-edit-drawer.css',
  '/css/components/recipe-editor.css',
  '/css/components/settings-drawer.css',
  '/css/components/snackbar.css',
  '/css/components/top-bar.css',

  // ---- JS App ----
  '/js/app.js',
  '/js/config.js',
  '/js/db.js',
  '/js/overlay-manager.js',
  '/js/pocketbase.js',
  '/js/router.js',
  '/js/store.js',

  // ---- JS Components ----
  '/js/components/app-nav.js',
  '/js/components/app-snackbar.js',
  '/js/components/confirm-dialog.js',
  '/js/components/content-dialog.js',
  '/js/components/create-account-sheet.js',
  '/js/components/grocery-list.js',
  '/js/components/grocery-row.js',
  '/js/components/ingredient-picker.js',
  '/js/components/item-editor.js',
  '/js/components/items-library.js',
  '/js/components/login-sheet.js',
  '/js/components/meal-planner.js',
  '/js/components/quantity-stepper.js',
  '/js/components/recipe-detail.js',
  '/js/components/recipe-editor.js',
  '/js/components/recipe-library.js',
  '/js/components/search-autocomplete.js',
  '/js/components/settings-panel.js',
  '/js/components/toggle-switch.js',
  '/js/components/top-bar.js',

  // ---- JS Strings ----
  '/js/strings/i18n.js',
  '/js/strings/en.js',
  '/js/strings/nl.js',

  // ---- JS Utils ----
  '/js/utils/category-colors.js',
  '/js/utils/date-utils.js',
  '/js/utils/dom-utils.js',
  '/js/utils/unit-suggestions.js',

  // ---- Vendor ----
  '/js/vendor/dexie.min.js',
  '/js/vendor/pocketbase.umd.js',

  // ---- Assets: Fonts ----
  '/assets/fonts/HankenGrotesk-Regular.ttf',
  '/assets/fonts/HankenGrotesk-SemiBold.ttf',
  '/assets/fonts/HankenGrotesk-Bold.ttf',

  // ---- Assets: Icons ----
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  // Clean up old caches and take control of clients immediately
  event.waitUntil(
    Promise.all([
      clients.claim(),
      caches.keys().then((keys) => {
        return Promise.all(
          keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))
        );
      })
    ])
  );
});

// Listen for background sync events to push dirty records
self.addEventListener('sync', (event) => {
  if (event.tag === 'grocery-sync') {
    event.waitUntil(
      // Post a message to all clients (tabs) to run the push queue
      self.clients.matchAll().then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'sync-push' });
        });
      })
    );
  }
});

self.addEventListener('fetch', (event) => {
  // Cache-First for shell assets, Network-First for everything else
  const url = new URL(event.request.url);

  // Never intercept non-GET requests.
  if (event.request.method !== 'GET') return;

  // Never cache PocketBase API traffic — auth tokens and live data must always
  // reach the network directly. The app's own store handles offline caching.
  if (url.pathname.startsWith('/api/')) return;

  // For app shell assets, stale-while-revalidate: serve cached instantly,
  // then update cache from network in background for next time
  if (ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        // Return cached version immediately (works offline)
        // Then fetch fresh version and update cache for next time
        const fetchPromise = fetch(event.request).then((response) => {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone));
          return response;
        }).catch(() => cached);
        return cached || fetchPromise;
      })
    );
  } else {
    // For everything else (API calls, fonts, etc.), network first with cache fallback
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          // Cache successful responses for offline use
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone));
          return response;
        })
        .catch(() => caches.match(event.request))
    );
  }
});