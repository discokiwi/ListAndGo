// @ts-check
/**
 * Application entry point for List&GO PWA.
 * Business Logic: Initialises the unified store (synchronous localStorage cache,
 * one-time non-destructive Dexie import and default seeding), restores any
 * stored PocketBase session, registers the router and wires the Service Worker.
 * The store is now the only module that talks to storage and PocketBase.
 * @module
 */

import { initRouter } from './router.js';
import { initOverlayManager } from './overlay-manager.js';
import { STRINGS } from './strings/i18n.js';
import { initStore, tryAutoRefresh } from './store.js';

// Import all Web Components so their customElements.define() calls execute.
// The router creates these elements by tag name, so they must be registered.
import './components/app-nav.js';
import './components/app-snackbar.js';
import './components/top-bar.js';
import './components/grocery-list.js';
import './components/grocery-row.js';
import './components/ingredient-picker.js';
import './components/items-library.js';
import './components/meal-planner.js';
import './components/recipe-library.js';
import './components/settings-panel.js';
import './components/login-sheet.js';
import './components/create-account-sheet.js';
import './components/toggle-switch.js';
import './components/quantity-stepper.js';
import './components/search-autocomplete.js';
import './components/confirm-dialog.js';
import './components/content-dialog.js';
import './components/recipe-detail.js';
import './components/recipe-editor.js';

/**
 * Register the Service Worker for offline-first support.
 * @returns {Promise<void>} Resolves after registration completes or fails.
 */
async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      const registration = await navigator.serviceWorker.register('sw.js');
      console.log('Service Worker registered:', registration.scope);
    } catch (err) {
      console.error('Service Worker registration failed:', err);
    }
  }
}

/**
 * Update the bottom nav labels from the current language bundle.
 * Business Logic: Called on startup and on every 'language-changed' event.
 * Updates the <span> children inside each nav <a> tag.
 * @returns {void}
 */
function updateNavLabels() {
  const nav = document.getElementById('app-nav');
  if (!nav) return;
  const listsLabel = nav.querySelector('#nav-lists-label');
  const planLabel = nav.querySelector('#nav-plan-label');
  const recipesLabel = nav.querySelector('#nav-recipes-label');
  const itemsLabel = nav.querySelector('#nav-items-label');
  if (listsLabel) listsLabel.textContent = STRINGS.nav.lists;
  if (planLabel) planLabel.textContent = STRINGS.nav.plan;
  if (recipesLabel) recipesLabel.textContent = STRINGS.nav.recipes;
  if (itemsLabel) itemsLabel.textContent = STRINGS.nav.items;
}

/**
 * Update page title from the current language bundle.
 * @returns {void}
 */
function updatePageTitle() {
  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = STRINGS.app.title;
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', STRINGS.app.description);
}

/**
 * Main app initialization.
 * @returns {Promise<void>} Resolves when boot wiring is complete.
 */
async function initApp() {
  try {
    await initStore();
  } catch (err) {
    console.error('Store init error:', err);
  }

  // Try to restore a previous PocketBase auth session (non-blocking)
  tryAutoRefresh().catch(() => {
    // Silent fail — cached data stays usable offline
  });

  // Initialize the overlay manager (blocks navigation while modals/drawers are open)
  initOverlayManager();

  // Apply initial language labels
  updatePageTitle();
  updateNavLabels();

  // React to language changes
  document.addEventListener('language-changed', () => {
    updatePageTitle();
    updateNavLabels();
  });

  // Start the SPA router
  initRouter();

  // Wire the top bar settings button to open the settings drawer
  const settingsDrawer = /** @type {{ open?: () => void } | null} */ (
    /** @type {unknown} */ (document.querySelector('settings-panel'))
  );
  document.addEventListener('open-settings', () => {
    if (settingsDrawer && typeof settingsDrawer.open === 'function') {
      settingsDrawer.open();
    }
  });

  // Listen for category changes to refresh the synchronous color cache
  document.addEventListener('categories-changed', async () => {
    const { loadCategoryColorCache } = await import('./utils/category-colors.js');
    await loadCategoryColorCache();
    document.dispatchEvent(new CustomEvent('items-updated'));
  });

  // Register Service Worker (non-blocking)
  registerServiceWorker().catch(console.warn);

  // A rolled-back write: the store already restored the previous state, so the
  // snackbar only has to tell the shopper the tap never reached the family.
  document.addEventListener('sync-failed', () => {
    const snackbar = /** @type {{ show?: (message: string, options?: object) => void } | null} */ (
      /** @type {unknown} */ (document.querySelector('app-snackbar'))
    );
    if (snackbar && typeof snackbar.show === 'function') {
      snackbar.show(STRINGS.sync.notSaved, { type: 'removed' });
    }
  });
}

// Boot the application
initApp().catch(console.error);

export { initApp };
