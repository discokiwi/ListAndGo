// @ts-check
/**
 * Unified data layer for List&GO.
 * Business Logic: The single module allowed to touch IndexedDB (read-only import),
 * localStorage and PocketBase. All synced collections live in memory as Maps for
 * instant reads, search, autocomplete, sorting and joins. Each collection is
 * mirrored to localStorage so the app starts instantly and works offline.
 * IndexedDB (Dexie) is only read once for the one-time import and is never
 * modified, keeping it as a non-destructive offline backup.
 * @module
 */

import { now } from './utils/date-utils.js';
import { formatQty } from './utils/dom-utils.js';
import {
  getClient as pbGetClient,
  login as pbLogin,
  createAccount as pbCreateAccount,
  logout as pbLogout,
  isAuthenticated,
  getUser as pbGetUser,
  autoRefresh,
} from './pocketbase.js';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * @typedef {object} BaseRecord
 * @property {string} id - UUID primary key.
 * @property {string} owner - PocketBase user id owning the record ('' when local-only).
 */

/**
 * @typedef {BaseRecord & {
 *   name: string,
 *   categoryId: string,
 *   unit: string,
 *   defaultQty: number,
 *   isEssential: boolean,
 *   isMultiUse: boolean
 * }} Item
 */

/**
 * @typedef {BaseRecord & {
 *   name: string,
 *   color: string,
 *   sortOrder: number
 * }} Category
 */

/**
 * @typedef {BaseRecord & {
 *   name: string
 * }} RecipeCategory
 */

/**
 * @typedef {BaseRecord & {
 *   title: string,
 *   recipeCategoryId: string,
 *   prepTime: number,
 *   servingsBase: number,
 *   instructionsUrl: string,
 *   notes: string,
 *   usedAt: string,
 *   isFavourite?: boolean
 * }} Recipe
 */

/**
 * @typedef {BaseRecord & {
 *   recipeId: string,
 *   itemId: string,
 *   quantity: number,
 *   unit: string
 * }} RecipeIngredient
 */

/**
 * @typedef {BaseRecord & {
 *   name: string,
 *   isActive: boolean,
 *   isArchived: boolean,
 *   createdAt: string
 * }} GroceryList
 */

/**
 * A grocery list line.
 * Business Logic: `qty` is display text, not a number — every contribution is
 * appended (e.g. "300 gram + 1 tablespoon + 0.1 kg") so the shopper can see how
 * the line was built up. `checkChangeAt` (ISO timestamp, '' when never toggled)
 * is stamped on every check/uncheck so the COMPLETED section can list the most
 * recently handled lines first.
 * @typedef {BaseRecord & {
 *   listId: string,
 *   itemId: string,
 *   name: string,
 *   categoryId: string,
 *   qty: string,
 *   isChecked: boolean,
 *   checkChangeAt: string,
 *   sourceRecipeIds: string
 * }} GroceryItem
 */

/**
 * @typedef {BaseRecord & {
 *   recipeId: string,
 *   servingsTarget: number,
 *   isCooked: boolean
 * }} MealPlan
 */

/**
 * @typedef {object} ItemInput
 * @property {string} name - Display name.
 * @property {string} categoryId - FK to categories.
 * @property {string} unit - Free-text unit.
 * @property {number} defaultQty - Default quantity.
 * @property {boolean} isEssential - Appears in Essentials quick-add.
 * @property {boolean} isMultiUse - Reusable staple vs one-time consumable.
 */

/**
 * @typedef {object} RecipeIngredientInput
 * @property {string} itemId - FK to items.
 * @property {number} quantity - Amount per servingsBase.
 * @property {string} unit - Free-text unit.
 */

/**
 * @typedef {object} RecipeInput
 * @property {string} title - Recipe title.
 * @property {string} recipeCategoryId - FK to recipe categories.
 * @property {number} prepTime - Minutes.
 * @property {number} servingsBase - Base portions.
 * @property {string} [instructionsUrl] - Optional source URL.
 * @property {string} [notes] - Free-text notes.
 * @property {boolean} [isFavourite] - Favourite flag.
 * @property {RecipeIngredientInput[]} [ingredients] - Ingredient list.
 */

/**
 * @typedef {object} RecipeWithIngredients
 * @property {Recipe} recipe - Recipe metadata.
 * @property {RecipeIngredient[]} ingredients - Recipe ingredients.
 */

/**
 * @typedef {RecipeIngredient & {
 *   itemName: string,
 *   categoryId: string,
 *   isMultiUse: boolean
 * }} EnrichedIngredient
 */

/**
 * @typedef {object} MealPlanWithRecipe
 * @property {MealPlan} mealPlan - The meal plan entry.
 * @property {Recipe | undefined} recipe - Joined recipe (undefined if deleted).
 */

/**
 * @typedef {object} User
 * @property {string} id - PocketBase user id.
 * @property {string} name - Display name.
 * @property {string} email - Email address.
 */

/**
 * @typedef {object} CategoryCache
 * @property {Map<string, Category>} byId - Categories keyed by id.
 * @property {Map<string, Category>} byName - Categories keyed by lower-case name.
 */

/**
 * @typedef {object} RecipeCategoryCache
 * @property {Map<string, RecipeCategory>} byId - Recipe categories keyed by id.
 * @property {Map<string, RecipeCategory>} byName - Recipe categories keyed by lower-case name.
 */

/**
 * Sync state shown in the UI.
 * - 'offline': no authenticated session, or the device is offline.
 * - 'syncing': a download or write is in flight.
 * - 'synced': the last server round-trip succeeded.
 * - 'error': the last round-trip failed while the device is online.
 * @typedef {'offline' | 'syncing' | 'synced' | 'error'} SyncStatus
 */

/**
 * Minimal PocketBase realtime surface used by the store.
 * Business Logic: The vendored UMD build ships without type declarations, so the
 * store describes only the calls it makes instead of pulling in SDK types.
 * @typedef {object} RealtimeServiceLike
 * @property {(topic: string, listener: (event: unknown) => void) => Promise<() => Promise<void>>} subscribe - Listen to a realtime topic.
 * @property {(topic?: string) => Promise<void>} unsubscribe - Drop listeners (all topics when omitted).
 * @property {() => Promise<void>} connect - Open the realtime EventSource when it is closed.
 * @property {boolean} isConnected - Whether an open EventSource with a client id exists.
 */

/**
 * Minimal PocketBase collection surface used by the store.
 * @typedef {object} CollectionServiceLike
 * @property {(options?: Record<string, unknown>) => Promise<Record<string, unknown>[]>} getFullList - Download every record of a collection.
 * @property {(id: string, body: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>} update - Patch one record.
 * @property {(body: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>} create - Create one record with a client-generated id.
 * @property {(id: string, options?: Record<string, unknown>) => Promise<void>} delete - Delete one record.
 */

/**
 * Minimal PocketBase client surface used by the store.
 * @typedef {object} PocketBaseLike
 * @property {(nameOrId: string) => CollectionServiceLike} collection - Get a collection service.
 * @property {RealtimeServiceLike} realtime - Shared realtime service.
 */

/**
 * Description of one collection mirrored between localStorage and PocketBase.
 * @typedef {object} SyncCollectionSpec
 * @property {string} local - Local collection name, also the localStorage cache key.
 * @property {string} remote - Matching PocketBase collection name.
 * @property {Map<string, BaseRecord>} map - In-memory map mirroring the collection.
 * @property {string[]} fields - Business fields stored on the server (id and owner excluded).
 */

/**
 * One check-off waiting to be written to PocketBase.
 * Business Logic: The queue carries the tap timestamp next to the state because
 * `checkChangeAt` orders the COMPLETED section — without it a re-download after
 * an offline tap would re-sort the shopper's just-checked lines.
 * @typedef {object} CheckQueueEntry
 * @property {boolean} isChecked - Checked state the shopper wants on the server.
 * @property {string} at - ISO timestamp of the tap.
 */

/* -------------------------------------------------------------------------- */
/* In-memory collections                                                       */
/* -------------------------------------------------------------------------- */

/** @type {Map<string, Item>} */
const itemsMap = new Map();
/** @type {Map<string, Category>} */
const categoriesMap = new Map();
/** @type {Map<string, RecipeCategory>} */
const recipeCategoriesMap = new Map();
/** @type {Map<string, Recipe>} */
const recipesMap = new Map();
/** @type {Map<string, RecipeIngredient>} */
const recipeIngredientsMap = new Map();
/** @type {Map<string, GroceryList>} */
const groceryListsMap = new Map();
/** @type {Map<string, GroceryItem>} */
const groceryItemsMap = new Map();
/** @type {Map<string, MealPlan>} */
const mealPlansMap = new Map();

/** Prefix for all localStorage cache keys owned by this module. */
const CACHE_PREFIX = 'listandgo:v2:';
/** Flag telling the store that the one-time import/seed already happened. */
const INITIALIZED_KEY = `${CACHE_PREFIX}initialized`;
/** Marker for the record shape of the cached collections (see migrateCachedCollections). */
const SCHEMA_KEY = `${CACHE_PREFIX}schema`;
/** Current cached shape: v3 dropped updatedAt, renamed unitId to unit, made qty display text. */
const SCHEMA_VERSION = '3';

/* -------------------------------------------------------------------------- */
/* Cache, change bus and shared helpers                                        */
/* -------------------------------------------------------------------------- */

/**
 * Build the localStorage cache key for a collection.
 * Business Logic: Namespacing keeps the cache versioned so a future schema
 * change can start clean without deleting unrelated browser storage.
 * @param {string} collection - Collection name.
 * @returns {string} The localStorage key.
 */
function cacheKey(collection) {
  return `${CACHE_PREFIX}${collection}`;
}

/**
 * Load a cached collection from localStorage into its Map.
 * Business Logic: Gives an instant, synchronous start-up from the last known
 * server data without waiting for any network request.
 * @template {BaseRecord} T
 * @param {string} collection - Collection name used for the cache key.
 * @param {Map<string, T>} target - Map that receives the cached records.
 * @returns {void}
 */
function loadCache(collection, target) {
  try {
    const raw = localStorage.getItem(cacheKey(collection));
    if (!raw) return;
    const parsed = /** @type {unknown} */ (JSON.parse(raw));
    if (!Array.isArray(parsed)) return;
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const record = /** @type {{ id?: unknown }} */ (entry);
      if (typeof record.id !== 'string') continue;
      target.set(record.id, /** @type {T} */ (entry));
    }
  } catch {
    // localStorage can be unavailable (private mode) — the app still works in memory.
  }
}

/**
 * Write a collection Map to its localStorage cache.
 * Business Logic: Persists every local change immediately so an offline reload
 * restores the exact same state.
 * @template {BaseRecord} T
 * @param {string} collection - Collection name used for the cache key.
 * @param {Map<string, T>} source - Map to serialise.
 * @returns {void}
 */
function persistCache(collection, source) {
  try {
    localStorage.setItem(cacheKey(collection), JSON.stringify([...source.values()]));
  } catch {
    // Quota exceeded or storage blocked — keep working from memory.
  }
}

/**
 * Remove every localStorage key owned by the store.
 * Business Logic: Used on logout so a shared device does not keep the previous
 * family's cached data or pending offline check-offs.
 * @returns {void}
 */
function clearAllCaches() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

/** @type {Map<string, Set<() => void>>} */
const subscribers = new Map();

/**
 * DOM event name dispatched for each collection (keeps existing components reactive).
 * @type {Record<string, string>}
 */
const DOM_EVENT_FOR_COLLECTION = {
  categories: 'categories-changed',
  recipeCategories: 'recipe-categories-changed',
  items: 'items-updated',
  recipes: 'recipes-changed',
  groceryItems: 'grocery-changed',
  groceryLists: 'grocery-changed',
  mealPlans: 'meal-plan-changed',
};

/**
 * Notify in-memory subscribers and DOM listeners about a collection change.
 * Business Logic: Components re-render from Maps after every write, replacing
 * Dexie's liveQuery with a simple pub/sub bus.
 * @param {string} collection - Name of the changed collection.
 * @returns {void}
 */
function notify(collection) {
  const set = subscribers.get(collection);
  if (set) {
    for (const callback of set) {
      try {
        callback();
      } catch (err) {
        console.error(`[Store] Subscriber failed for ${collection}:`, err);
      }
    }
  }
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('store-changed', { detail: { collection } }));
  const eventName = DOM_EVENT_FOR_COLLECTION[collection];
  if (eventName) {
    document.dispatchEvent(new CustomEvent(eventName));
  }
}

/**
 * Persist a collection to localStorage and notify subscribers.
 * Business Logic: Every mutation funnels through here so cache and UI can
 * never drift apart.
 * @template {BaseRecord} T
 * @param {string} collection - Collection name.
 * @param {Map<string, T>} map - In-memory collection.
 * @returns {void}
 */
function commit(collection, map) {
  persistCache(collection, map);
  notify(collection);
}

/**
 * Subscribe to changes in a data collection.
 * Business Logic: Gives components a lifecycle-safe replacement for Dexie's
 * liveQuery; the returned function unsubscribes on disconnect.
 * @param {string} collection - Collection name to watch.
 * @param {() => void} callback - Invoked after the collection changes.
 * @returns {() => void} Unsubscribe function.
 */
export function subscribe(collection, callback) {
  let set = subscribers.get(collection);
  if (!set) {
    set = new Set();
    subscribers.set(collection, set);
  }
  set.add(callback);
  return () => {
    set.delete(callback);
  };
}

/**
 * Get the current PocketBase user id for new records.
 * Business Logic: PocketBase API rules require the owner field to equal the
 * authenticated user id; storing it locally keeps offline-created records
 * ready to sync later.
 * @returns {string} The authenticated user id, or '' when not logged in.
 */
function getOwner() {
  const user = /** @type {{ id?: unknown } | null} */ (pbGetUser());
  return user && typeof user.id === 'string' ? user.id : '';
}

/**
 * Return the values of a Map as a plain array.
 * Business Logic: Reads never hand out the live Map so callers cannot mutate
 * the store without going through a write API.
 * @template T
 * @param {Map<string, T>} map - Source map.
 * @returns {T[]} Array of values.
 */
function valuesOf(map) {
  return [...map.values()];
}

/* -------------------------------------------------------------------------- */
/* Categories                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * In-memory category cache for synchronous lookups during render.
 * @type {CategoryCache}
 */
export const categoryCache = {
  byId: new Map(),
  byName: new Map(),
};

/**
 * The 11 default grocery categories with their palette colors.
 * @type {{ name: string, color: string }[]}
 */
const DEFAULT_CATEGORIES = [
  { name: 'Groenten & Fruit', color: '#2D6A4F' },
  { name: 'Beenhouwerij', color: '#BC4749' },
  { name: 'Zuivel', color: '#4895EF' },
  { name: 'Brood / Ontbijt', color: '#D4A373' },
  { name: 'Snacks', color: '#FB8B24' },
  { name: 'Droge Voeding', color: '#FFBE0B' },
  { name: 'Conserveren', color: '#7209B7' },
  { name: 'Diepvries', color: '#4CC9F0' },
  { name: 'Drank', color: '#F72585' },
  { name: 'Non-food', color: '#7F5539' },
  { name: 'Wijn', color: '#8338EC' },
];

/**
 * List categories sorted by store-layout order, then alphabetically.
 * Business Logic: The sortOrder mirrors the physical walk through the store,
 * so the grocery list and items library show categories in shopping order.
 * @returns {Category[]} Sorted categories.
 */
function listCategories() {
  const all = valuesOf(categoriesMap);
  all.sort((a, b) => {
    const orderA = a.sortOrder ?? 999;
    const orderB = b.sortOrder ?? 999;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });
  return all;
}

/**
 * Get all categories sorted by store-layout order.
 * @returns {Promise<Category[]>} Sorted categories.
 */
export async function getAllCategories() {
  return listCategories();
}

/**
 * Get a single category by UUID.
 * @param {string} id - Category UUID.
 * @returns {Promise<Category | undefined>} The matching category.
 */
export async function getCategoryById(id) {
  return categoriesMap.get(id);
}

/**
 * Find a category by name (case-insensitive).
 * @param {string} name - Category name to find.
 * @returns {Promise<Category | undefined>} The matching category.
 */
export async function getCategoryByName(name) {
  const lower = name.toLowerCase();
  return listCategories().find((cat) => cat.name.toLowerCase() === lower);
}

/**
 * Refresh the in-memory category cache from the Map.
 * Business Logic: Components resolve names and colors synchronously, so the
 * cache is rebuilt before any change notification is dispatched.
 * @returns {Promise<void>} Resolves when the cache is rebuilt.
 */
export async function refreshCategoryCache() {
  categoryCache.byId.clear();
  categoryCache.byName.clear();
  for (const cat of listCategories()) {
    categoryCache.byId.set(cat.id, cat);
    categoryCache.byName.set(cat.name.toLowerCase(), cat);
  }
}

/**
 * Seed the default categories when the collection is empty.
 * @returns {Promise<void>} Resolves when seeding and cache refresh finish.
 */
export async function seedCategories() {
  if (categoriesMap.size === 0) {
    const owner = getOwner();
    DEFAULT_CATEGORIES.forEach((entry, index) => {
      const id = crypto.randomUUID();
      categoriesMap.set(id, {
        id,
        owner,
        name: entry.name,
        color: entry.color,
        sortOrder: index,
      });
    });
    persistCache('categories', categoriesMap);
    await refreshCategoryCache();
    notify('categories');
    return;
  }
  await refreshCategoryCache();
}

/**
 * Add a new category at the end of the store layout.
 * @param {string} name - Display name.
 * @param {string} color - Hex color value.
 * @returns {Promise<string>} The new category UUID.
 */
export async function addCategory(name, color) {
  const maxOrder = listCategories().reduce(
    (max, cat) => Math.max(max, cat.sortOrder ?? -1),
    -1,
  );
  const id = crypto.randomUUID();
  /** @type {Category} */
  const category = {
    id,
    owner: getOwner(),
    name,
    color,
    sortOrder: maxOrder + 1,
  };
  categoriesMap.set(id, category);
  await refreshCategoryCache();
  commit('categories', categoriesMap);
  await syncUpsert('categories', category, null);
  return id;
}

/**
 * Update the store-layout order from an ordered array of category ids.
 * @param {string[]} orderedIds - Category ids in their desired order.
 * @returns {Promise<void>} Resolves when the new order is saved.
 */
export async function updateCategoryOrder(orderedIds) {
  /** @type {{ previous: Category, next: Category }[]} */
  const changes = [];
  orderedIds.forEach((id, index) => {
    const cat = categoriesMap.get(id);
    if (!cat || cat.sortOrder === index) return;
    /** @type {Category} */
    const next = { ...cat, sortOrder: index };
    categoriesMap.set(id, next);
    changes.push({ previous: cat, next });
  });
  await refreshCategoryCache();
  commit('categories', categoriesMap);
  for (const change of changes) {
    await syncUpsert('categories', change.next, change.previous);
  }
}

/**
 * Update a category's name and/or color.
 * @param {string} id - Category UUID.
 * @param {Partial<Pick<Category, 'name' | 'color'>>} changes - Fields to update.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateCategory(id, changes) {
  const cat = categoriesMap.get(id);
  if (!cat) return;
  /** @type {Category} */
  const updated = { ...cat, ...changes };
  categoriesMap.set(id, updated);
  await refreshCategoryCache();
  commit('categories', categoriesMap);
  await syncUpsert('categories', updated, cat);
}

/**
 * Delete a category by UUID.
 * Business Logic: Items keep their categoryId and fall back to the neutral
 * "Other" group in the UI, so no product data is lost.
 * @param {string} id - Category UUID.
 * @returns {Promise<void>} Resolves when the category is removed.
 */
export async function deleteCategory(id) {
  const cat = categoriesMap.get(id);
  if (!cat) return;
  categoriesMap.delete(id);
  await refreshCategoryCache();
  commit('categories', categoriesMap);
  await syncDelete('categories', cat);
}

/**
 * Reset all categories to the default seeded set.
 * Business Logic: Rebuilding the aisles locally would orphan every item that
 * points at the old category ids, so this stays a local rebuild and is never
 * pushed — the family's categories survive on the server until the next sync.
 * @returns {Promise<void>} Resolves when defaults are restored.
 */
export async function resetCategories() {
  categoriesMap.clear();
  await seedCategories();
}

/**
 * Get the display name for a category id from the cache.
 * @param {string} categoryId - Category UUID.
 * @returns {string} Category name, or 'Other' if not found.
 */
export function getCategoryName(categoryId) {
  const cat = categoryCache.byId.get(categoryId);
  return cat ? cat.name : 'Other';
}

/**
 * Get the accent color for a category id from the cache.
 * @param {string} categoryId - Category UUID.
 * @returns {string} CSS color value, or a neutral fallback.
 */
export function getCategoryColor(categoryId) {
  const cat = categoryCache.byId.get(categoryId);
  return cat ? cat.color : '#bfc9c1';
}

/**
 * Get a mapping of category ids to their display names.
 * @returns {Record<string, string>} Map of category id to name.
 */
export function getCategoryLabels() {
  /** @type {Record<string, string>} */
  const labels = {};
  for (const [id, cat] of categoryCache.byId) {
    labels[id] = cat.name;
  }
  return labels;
}

/**
 * Sort category ids by their store-layout sortOrder.
 * Business Logic: Shared by grocery-list and items-library so category groups
 * always follow the same shopping route.
 * @param {string[]} categoryIds - Category ids to sort.
 * @returns {string[]} Sorted category ids.
 */
export function sortCategoriesByOrder(categoryIds) {
  return [...categoryIds].sort((a, b) => {
    const catA = categoryCache.byId.get(a);
    const catB = categoryCache.byId.get(b);
    const orderA = catA?.sortOrder ?? 999;
    const orderB = catB?.sortOrder ?? 999;
    if (orderA !== orderB) return orderA - orderB;
    return (catA?.name || a).localeCompare(catB?.name || b);
  });
}

/* -------------------------------------------------------------------------- */
/* Recipe categories                                                           */
/* -------------------------------------------------------------------------- */

/**
 * In-memory recipe category cache for synchronous lookups.
 * @type {RecipeCategoryCache}
 */
export const recipeCategoryCache = {
  byId: new Map(),
  byName: new Map(),
};

/**
 * The 12 default recipe categories (meal-type labels).
 * @type {{ name: string }[]}
 */
const DEFAULT_RECIPE_CATEGORIES = [
  { name: 'Pasta' },
  { name: 'Salad' },
  { name: 'Soup' },
  { name: 'Stir-fry' },
  { name: 'Bake' },
  { name: 'Breakfast' },
  { name: 'Dessert' },
  { name: 'Grill' },
  { name: 'One-Pot' },
  { name: 'Appetizer' },
  { name: 'Side' },
  { name: 'Quick' },
];

/**
 * List recipe categories alphabetically.
 * @returns {RecipeCategory[]} Sorted recipe categories.
 */
function listRecipeCategories() {
  return valuesOf(recipeCategoriesMap).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Get all recipe categories sorted by name.
 * @returns {Promise<RecipeCategory[]>} Sorted recipe categories.
 */
export async function getAllRecipeCategories() {
  return listRecipeCategories();
}

/**
 * Get a single recipe category by UUID.
 * @param {string} id - Recipe category UUID.
 * @returns {Promise<RecipeCategory | undefined>} The matching category.
 */
export async function getRecipeCategoryById(id) {
  return recipeCategoriesMap.get(id);
}

/**
 * Refresh the in-memory recipe category cache from the Map.
 * @returns {Promise<void>} Resolves when the cache is rebuilt.
 */
export async function refreshRecipeCategoryCache() {
  recipeCategoryCache.byId.clear();
  recipeCategoryCache.byName.clear();
  for (const cat of listRecipeCategories()) {
    recipeCategoryCache.byId.set(cat.id, cat);
    recipeCategoryCache.byName.set(cat.name.toLowerCase(), cat);
  }
}

/**
 * Seed the default recipe categories when the collection is empty.
 * @returns {Promise<void>} Resolves when seeding and cache refresh finish.
 */
export async function seedRecipeCategories() {
  if (recipeCategoriesMap.size === 0) {
    const owner = getOwner();
    DEFAULT_RECIPE_CATEGORIES.forEach((entry) => {
      const id = crypto.randomUUID();
      recipeCategoriesMap.set(id, { id, owner, name: entry.name });
    });
    persistCache('recipeCategories', recipeCategoriesMap);
    await refreshRecipeCategoryCache();
    notify('recipeCategories');
    return;
  }
  await refreshRecipeCategoryCache();
}

/**
 * Add a new recipe category.
 * @param {string} name - Display name.
 * @returns {Promise<string>} The new recipe category UUID.
 */
export async function addRecipeCategory(name) {
  const id = crypto.randomUUID();
  /** @type {RecipeCategory} */
  const category = { id, owner: getOwner(), name };
  recipeCategoriesMap.set(id, category);
  await refreshRecipeCategoryCache();
  commit('recipeCategories', recipeCategoriesMap);
  await syncUpsert('recipeCategories', category, null);
  return id;
}

/**
 * Rename a recipe category.
 * @param {string} id - Recipe category UUID.
 * @param {string} name - New display name.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateRecipeCategory(id, name) {
  const cat = recipeCategoriesMap.get(id);
  if (!cat) return;
  /** @type {RecipeCategory} */
  const updated = { ...cat, name };
  recipeCategoriesMap.set(id, updated);
  await refreshRecipeCategoryCache();
  commit('recipeCategories', recipeCategoriesMap);
  await syncUpsert('recipeCategories', updated, cat);
}

/**
 * Delete a recipe category by UUID.
 * @param {string} id - Recipe category UUID.
 * @returns {Promise<void>} Resolves when the category is removed.
 */
export async function deleteRecipeCategory(id) {
  const cat = recipeCategoriesMap.get(id);
  if (!cat) return;
  recipeCategoriesMap.delete(id);
  await refreshRecipeCategoryCache();
  commit('recipeCategories', recipeCategoriesMap);
  await syncDelete('recipeCategories', cat);
}

/**
 * Get the display name for a recipe category id from the cache.
 * @param {string} recipeCategoryId - Recipe category UUID.
 * @returns {string} Recipe category name, or 'Uncategorized'.
 */
export function getRecipeCategoryName(recipeCategoryId) {
  const cat = recipeCategoryCache.byId.get(recipeCategoryId);
  return cat ? cat.name : 'Uncategorized';
}

/* -------------------------------------------------------------------------- */
/* Items library                                                               */
/* -------------------------------------------------------------------------- */

/**
 * List all items sorted by name.
 * @returns {Item[]} Sorted items.
 */
function listItems() {
  return valuesOf(itemsMap).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Retrieve all items sorted by name.
 * @returns {Promise<Item[]>} All items.
 */
export async function getAllItems() {
  return listItems();
}

/**
 * Get a single item by UUID.
 * @param {string} id - Item UUID.
 * @returns {Promise<Item | undefined>} The matching item.
 */
export async function getItemById(id) {
  return itemsMap.get(id);
}

/**
 * Search items by name substring (for autocomplete).
 * Business Logic: Runs entirely in memory so typing stays instant even offline.
 * @param {string} query - The search string.
 * @returns {Promise<Item[]>} Up to 20 matching items.
 */
export async function searchItems(query) {
  if (!query) return [];
  const lower = query.toLowerCase();
  return listItems()
    .filter((item) => item.name.toLowerCase().includes(lower))
    .slice(0, 20);
}

/**
 * Get all essential items for the quick-add sheet.
 * @returns {Promise<Item[]>} Essential items sorted by name.
 */
export async function getEssentialItems() {
  return listItems().filter((item) => item.isEssential);
}

/**
 * Add a new item to the library.
 * @param {ItemInput} data - Item fields.
 * @returns {Promise<string>} The new item UUID.
 */
export async function addItem(data) {
  const id = crypto.randomUUID();
  /** @type {Item} */
  const item = {
    id,
    owner: getOwner(),
    name: data.name,
    categoryId: data.categoryId || '',
    unit: data.unit || 'stuks',
    defaultQty: data.defaultQty || 1,
    isEssential: !!data.isEssential,
    isMultiUse: !!data.isMultiUse,
  };
  itemsMap.set(id, item);
  commit('items', itemsMap);
  await syncUpsert('items', item, null);
  return id;
}

/**
 * Update an existing item.
 * @param {Item} item - Full item record with id.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateItem(item) {
  const previous = itemsMap.get(item.id);
  if (!previous) return;
  /** @type {Item} */
  const updated = { ...item, owner: item.owner || getOwner() };
  itemsMap.set(item.id, updated);
  commit('items', itemsMap);
  await syncUpsert('items', updated, previous);
}

/**
 * Delete an item and cascade its recipe ingredients.
 * Business Logic: PocketBase does not enforce relational integrity, and a
 * recipe line pointing at a deleted product would show "Unknown Item", so the
 * dependent ingredient rows are removed with the item — on this device and on
 * the server.
 * @param {string} id - Item UUID.
 * @returns {Promise<void>} Resolves when the item is removed.
 */
export async function deleteItem(id) {
  const item = itemsMap.get(id);
  if (!item) return;
  itemsMap.delete(id);
  /** @type {RecipeIngredient[]} */
  const removedIngredients = [];
  for (const [ingredientId, ingredient] of recipeIngredientsMap) {
    if (ingredient.itemId === id) {
      recipeIngredientsMap.delete(ingredientId);
      removedIngredients.push(ingredient);
    }
  }
  commit('items', itemsMap);
  if (removedIngredients.length > 0) commit('recipeIngredients', recipeIngredientsMap);
  for (const ingredient of removedIngredients) {
    await syncDelete('recipeIngredients', ingredient);
  }
  await syncDelete('items', item);
}

/**
 * Default item catalogue: [name, category name, unit, default qty, essential, multi-use].
 * @type {Array<[string, string, string, number, boolean, boolean]>}
 */
const DEFAULT_ITEMS = [
  ['Appel', 'Groenten & Fruit', 'stuks', 4, true, true],
  ['Banaan', 'Groenten & Fruit', 'stuks', 6, true, true],
  ['Wortel', 'Groenten & Fruit', 'kg', 1, false, true],
  ['Sla', 'Groenten & Fruit', 'stuks', 1, false, false],
  ['Tomaat', 'Groenten & Fruit', 'stuks', 6, false, true],
  ['Ui', 'Groenten & Fruit', 'kg', 1, false, true],
  ['Aardappel', 'Groenten & Fruit', 'kg', 2, false, true],
  ['Knoflook', 'Groenten & Fruit', 'stuks', 3, false, true],
  ['Melk', 'Zuivel', 'liter', 1, true, false],
  ['Boter', 'Zuivel', 'stuks', 1, false, false],
  ['Kaas', 'Zuivel', 'gram', 200, false, true],
  ['Yoghurt', 'Zuivel', 'stuks', 4, false, false],
  ['Eieren', 'Zuivel', 'stuks', 12, true, true],
  ['Brood', 'Brood / Ontbijt', 'stuks', 1, true, false],
  ['Croissant', 'Brood / Ontbijt', 'stuks', 4, false, false],
  ['Kipfilet', 'Beenhouwerij', 'gram', 500, false, false],
  ['Gehakt', 'Beenhouwerij', 'gram', 500, false, false],
  ['Zalmfilet', 'Beenhouwerij', 'gram', 300, false, false],
  ['Rijst', 'Droge Voeding', 'kg', 1, false, true],
  ['Pasta', 'Droge Voeding', 'gram', 500, false, true],
  ['Olijfolie', 'Droge Voeding', 'liter', 1, false, true],
  ['Zout', 'Droge Voeding', 'stuks', 1, false, true],
  ['Zwarte Peper', 'Droge Voeding', 'stuks', 1, false, true],
  ['Tomaten in Blik', 'Conserveren', 'stuks', 2, false, true],
  ['Diepvrieserwten', 'Diepvries', 'gram', 500, false, true],
  ['Sinaasappelsap', 'Drank', 'liter', 1, false, false],
  ['Koffie', 'Drank', 'stuks', 1, false, true],
  ['Chips', 'Snacks', 'stuks', 1, false, false],
  ['Tandpasta', 'Non-food', 'stuks', 1, false, false],
  ['Hondenvoer', 'Non-food', 'kg', 2, false, false],
];

/**
 * Seed the default item catalogue when the library is empty.
 * Business Logic: Categories are seeded first so every default item gets a
 * valid category reference.
 * @returns {Promise<void>} Resolves when seeding finishes.
 */
export async function seedItems() {
  await seedCategories();
  if (itemsMap.size > 0) return;

  const owner = getOwner();
  /** @type {Map<string, string>} */
  const categoryIdByName = new Map();
  for (const cat of categoriesMap.values()) {
    categoryIdByName.set(cat.name, cat.id);
  }

  for (const [name, categoryName, unit, defaultQty, isEssential, isMultiUse] of DEFAULT_ITEMS) {
    const id = crypto.randomUUID();
    itemsMap.set(id, {
      id,
      owner,
      name,
      categoryId: categoryIdByName.get(categoryName) || '',
      unit,
      defaultQty,
      isEssential,
      isMultiUse,
    });
  }
  persistCache('items', itemsMap);
  notify('items');
}

/* -------------------------------------------------------------------------- */
/* Recipes                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * List all recipes sorted by title.
 * @returns {Recipe[]} Sorted recipes.
 */
function listRecipes() {
  return valuesOf(recipesMap).sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Get all recipes ordered by title.
 * @returns {Promise<Recipe[]>} All recipes.
 */
export async function getAllRecipes() {
  return listRecipes();
}

/**
 * Search recipes by title or recipe category id.
 * @param {string} query - Search string.
 * @returns {Promise<Recipe[]>} Matching recipes.
 */
export async function searchRecipes(query) {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return listRecipes();
  return valuesOf(recipesMap).filter((recipe) => {
    const titleMatch = recipe.title.toLowerCase().includes(trimmed);
    const categoryMatch = recipe.recipeCategoryId.toLowerCase().includes(trimmed);
    return titleMatch || categoryMatch;
  });
}

/**
 * Get a single recipe by UUID.
 * @param {string} id - Recipe UUID.
 * @returns {Promise<Recipe | undefined>} The matching recipe.
 */
export async function getRecipeById(id) {
  return recipesMap.get(id);
}

/**
 * Get all ingredients for a recipe.
 * @param {string} recipeId - Recipe UUID.
 * @returns {Promise<RecipeIngredient[]>} The recipe ingredients.
 */
export async function getRecipeIngredients(recipeId) {
  return valuesOf(recipeIngredientsMap).filter((ing) => ing.recipeId === recipeId);
}

/**
 * Get a recipe together with its ingredients.
 * @param {string} id - Recipe UUID.
 * @returns {Promise<RecipeWithIngredients | undefined>} Recipe plus ingredients.
 */
export async function getRecipeWithIngredients(id) {
  const recipe = recipesMap.get(id);
  if (!recipe) return undefined;
  const ingredients = await getRecipeIngredients(id);
  return { recipe, ingredients };
}

/**
 * Join ingredients onto a list of recipes.
 * @param {Recipe[]} recipes - Recipes to enrich.
 * @returns {Promise<RecipeWithIngredients[]>} Recipes with their ingredients.
 */
export async function enrichRecipesWithIngredients(recipes) {
  const wanted = new Set(recipes.map((recipe) => recipe.id));
  /** @type {Map<string, RecipeIngredient[]>} */
  const grouped = new Map();
  for (const ingredient of recipeIngredientsMap.values()) {
    if (!wanted.has(ingredient.recipeId)) continue;
    const group = grouped.get(ingredient.recipeId);
    if (group) {
      group.push({ ...ingredient });
    } else {
      grouped.set(ingredient.recipeId, [{ ...ingredient }]);
    }
  }
  return recipes.map((recipe) => ({
    recipe,
    ingredients: grouped.get(recipe.id) || [],
  }));
}

/**
 * Get recipes that belong to a recipe category.
 * @param {string} recipeCategoryId - Recipe category UUID.
 * @returns {Promise<Recipe[]>} Matching recipes.
 */
export async function getRecipesByCategory(recipeCategoryId) {
  return valuesOf(recipesMap).filter((recipe) => recipe.recipeCategoryId === recipeCategoryId);
}

/**
 * Get recipes that can be prepared within a time limit.
 * @param {number} maxMinutes - Maximum prep time in minutes.
 * @returns {Promise<Recipe[]>} Matching recipes.
 */
export async function getRecipesUnderTime(maxMinutes) {
  return valuesOf(recipesMap).filter((recipe) => recipe.prepTime <= maxMinutes);
}

/**
 * Get the recipes that were most recently put on the meal plan.
 * Business Logic: "Recent" means recently planned, not recently edited; a
 * recipe that was never added to the plan sinks to the bottom (usedAt is '').
 * @param {number} [limit] - Maximum number of recipes to return.
 * @returns {Promise<Recipe[]>} Recent recipes, newest first.
 */
export async function getRecentRecipes(limit = 20) {
  return valuesOf(recipesMap)
    .sort((a, b) =>
      (b.usedAt || '').localeCompare(a.usedAt || '') || a.title.localeCompare(b.title),
    )
    .slice(0, limit);
}

/**
 * Get all recipes marked as favourite.
 * @returns {Promise<Recipe[]>} Favourite recipes.
 */
export async function getFavouriteRecipes() {
  return valuesOf(recipesMap).filter((recipe) => recipe.isFavourite === true);
}

/**
 * Add a new recipe together with its ingredients.
 * Business Logic: Recipe and ingredient rows are written in one step so the
 * UI never sees a recipe without the lines it was saved with.
 * @param {RecipeInput} input - Recipe data and ingredient list.
 * @returns {Promise<string>} The new recipe UUID.
 */
export async function addRecipe(input) {
  const id = crypto.randomUUID();
  const owner = getOwner();

  /** @type {Recipe} */
  const recipe = {
    id,
    owner,
    title: input.title,
    recipeCategoryId: input.recipeCategoryId || 'uncategorized',
    prepTime: input.prepTime || 0,
    servingsBase: input.servingsBase || 4,
    instructionsUrl: input.instructionsUrl || '',
    notes: input.notes || '',
    usedAt: '',
  };
  if (input.isFavourite !== undefined) {
    recipe.isFavourite = input.isFavourite;
  }
  recipesMap.set(id, recipe);

  /** @type {RecipeIngredient[]} */
  const createdIngredients = [];
  const ingredients = input.ingredients || [];
  if (ingredients.length > 0) {
    for (const ing of ingredients) {
      const ingredientId = crypto.randomUUID();
      /** @type {RecipeIngredient} */
      const ingredient = {
        id: ingredientId,
        owner,
        recipeId: id,
        itemId: ing.itemId,
        quantity: ing.quantity || 1,
        unit: ing.unit || 'pcs',
      };
      recipeIngredientsMap.set(ingredientId, ingredient);
      createdIngredients.push(ingredient);
    }
    persistCache('recipeIngredients', recipeIngredientsMap);
  }

  commit('recipes', recipesMap);
  if (ingredients.length > 0) notify('recipeIngredients');

  await syncUpsert('recipes', recipe, null);
  for (const ingredient of createdIngredients) {
    await syncUpsert('recipeIngredients', ingredient, null);
  }
  return id;
}

/**
 * Update a recipe's metadata fields.
 * @param {string} id - Recipe UUID.
 * @param {Partial<RecipeInput>} data - Fields to update.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateRecipe(id, data) {
  const recipe = recipesMap.get(id);
  if (!recipe) return;
  /** @type {Recipe} */
  const updated = { ...recipe };
  if (data.title !== undefined) updated.title = data.title;
  if (data.recipeCategoryId !== undefined) updated.recipeCategoryId = data.recipeCategoryId;
  if (data.prepTime !== undefined) updated.prepTime = data.prepTime;
  if (data.servingsBase !== undefined) updated.servingsBase = data.servingsBase;
  if (data.instructionsUrl !== undefined) updated.instructionsUrl = data.instructionsUrl;
  if (data.notes !== undefined) updated.notes = data.notes;
  if (data.isFavourite !== undefined) updated.isFavourite = data.isFavourite;
  recipesMap.set(id, updated);
  commit('recipes', recipesMap);
  await syncUpsert('recipes', updated, recipe);
}

/**
 * Replace all ingredients for a recipe.
 * Business Logic: Old lines are removed and the submitted list inserted so
 * editing a recipe never leaves orphaned ingredient rows behind — on this
 * device and on the server.
 * @param {string} recipeId - Recipe UUID.
 * @param {RecipeIngredientInput[]} ingredients - New ingredient list.
 * @returns {Promise<void>} Resolves when the list is replaced.
 */
export async function replaceRecipeIngredients(recipeId, ingredients) {
  const owner = getOwner();

  /** @type {RecipeIngredient[]} */
  const removed = [];
  for (const [ingredientId, ing] of recipeIngredientsMap) {
    if (ing.recipeId === recipeId) {
      removed.push(ing);
      recipeIngredientsMap.delete(ingredientId);
    }
  }

  /** @type {RecipeIngredient[]} */
  const created = [];
  for (const ing of ingredients) {
    const ingredientId = crypto.randomUUID();
    /** @type {RecipeIngredient} */
    const ingredient = {
      id: ingredientId,
      owner,
      recipeId,
      itemId: ing.itemId,
      quantity: ing.quantity || 1,
      unit: ing.unit || 'pcs',
    };
    recipeIngredientsMap.set(ingredientId, ingredient);
    created.push(ingredient);
  }
  commit('recipeIngredients', recipeIngredientsMap);

  for (const ingredient of removed) {
    await syncDelete('recipeIngredients', ingredient);
  }
  for (const ingredient of created) {
    await syncUpsert('recipeIngredients', ingredient, null);
  }
}

/**
 * Delete a recipe and cascade its ingredients.
 * @param {string} id - Recipe UUID.
 * @returns {Promise<void>} Resolves when the recipe is removed.
 */
export async function deleteRecipe(id) {
  const recipe = recipesMap.get(id);
  if (!recipe) return;
  recipesMap.delete(id);
  /** @type {RecipeIngredient[]} */
  const removedIngredients = [];
  for (const [ingredientId, ing] of recipeIngredientsMap) {
    if (ing.recipeId === id) {
      removedIngredients.push(ing);
      recipeIngredientsMap.delete(ingredientId);
    }
  }
  commit('recipes', recipesMap);
  commit('recipeIngredients', recipeIngredientsMap);

  for (const ingredient of removedIngredients) {
    await syncDelete('recipeIngredients', ingredient);
  }
  await syncDelete('recipes', recipe);
}

/**
 * Join item details (name, category, multi-use flag) onto ingredients.
 * Business Logic: Recipe views show which store section an ingredient belongs
 * to and whether it is a staple, without a separate lookup per row.
 * @param {RecipeIngredient[]} ingredients - Ingredients to enrich.
 * @returns {Promise<EnrichedIngredient[]>} Ingredients with item details.
 */
export async function enrichIngredients(ingredients) {
  return ingredients.map((ingredient) => {
    const item = itemsMap.get(ingredient.itemId);
    return {
      ...ingredient,
      itemName: item?.name || 'Unknown Item',
      categoryId: item?.categoryId || 'uncategorized',
      isMultiUse: item?.isMultiUse ?? false,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Grocery lists and line items                                                */
/* -------------------------------------------------------------------------- */

/**
 * In-memory snapshot of the active list for synchronous first render.
 * Business Logic: When the grocery-list component is recreated on tab switch,
 * this cache prevents a flash of empty state during the View Transition.
 * @type {{ listId: string | null, items: GroceryItem[] }}
 */
export const groceryCache = {
  listId: null,
  items: [],
};

/**
 * Parse a grocery item's sourceRecipeIds JSON string.
 * @param {string} raw - JSON string of recipe ids.
 * @returns {string[]} Array of recipe ids.
 */
function parseSourceIds(raw) {
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(raw || '[]'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id) => typeof id === 'string');
  } catch {
    return [];
  }
}

/**
 * Get the active grocery list, creating a default one if none exists.
 * Business Logic: The app must always have an active list for the meal
 * planner and quick-add actions to write into.
 * @returns {Promise<GroceryList>} The active list.
 */
export async function getOrCreateActiveList() {
  for (const list of groceryListsMap.values()) {
    if (list.isActive) {
      groceryCache.listId = list.id;
      return list;
    }
  }

  /** @type {GroceryList} */
  const list = {
    id: crypto.randomUUID(),
    owner: getOwner(),
    name: 'Weekly Shop',
    isActive: true,
    isArchived: false,
    createdAt: now(),
  };
  groceryListsMap.set(list.id, list);
  groceryCache.listId = list.id;
  commit('groceryLists', groceryListsMap);
  await syncUpsert('groceryLists', list, null);
  return list;
}

/**
 * Get all items for a list, sorted for in-store use.
 * Business Logic: Unchecked items come first, grouped by category order so
 * the shopper walks the store once; checked items drop to the bottom, most
 * recently checked first.
 * @param {string} listId - Grocery list UUID.
 * @returns {Promise<GroceryItem[]>} Sorted grocery items.
 */
export async function getGroceryItems(listId) {
  const items = valuesOf(groceryItemsMap)
    .filter((gi) => gi.listId === listId)
    .map((gi) => ({ ...gi }));

  items.sort((a, b) => {
    if (a.isChecked !== b.isChecked) {
      return a.isChecked ? 1 : -1;
    }
    if (a.isChecked) {
      return (b.checkChangeAt || '').localeCompare(a.checkChangeAt || '');
    }
    return (a.categoryId || '').localeCompare(b.categoryId || '');
  });

  return items;
}

/**
 * Get all items for a list grouped by category id.
 * @param {string} listId - Grocery list UUID.
 * @returns {Promise<Map<string, GroceryItem[]>>} Items grouped by category.
 */
export async function getGroceryItemsByCategory(listId) {
  const items = await getGroceryItems(listId);
  /** @type {Map<string, GroceryItem[]>} */
  const grouped = new Map();
  for (const item of items) {
    const key = item.categoryId || 'other';
    const group = grouped.get(key);
    if (group) {
      group.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }
  return grouped;
}

/**
 * Append one quantity contribution to a line's display text.
 * Business Logic: The shopper keeps every contribution visible (e.g.
 * "300 gram + 1 tablespoon") instead of silently summing mixed units, so the
 * line still answers "what went into this?" while standing in the aisle.
 * @param {string} existing - Current display text of the line ('' for a new line).
 * @param {number} qty - Quantity of the new contribution.
 * @param {string} unit - Unit of the new contribution.
 * @returns {string} The combined display text.
 */
function joinQtyText(existing, qty, unit) {
  const addition = formatQty(qty, unit);
  const current = (existing || '').trim();
  return current ? `${current} + ${addition}` : addition;
}

/**
 * Add a grocery line, or append to the quantity text of an existing line.
 * Business Logic: Adding the same product twice (from recipes or essentials)
 * merges into one line so the shopper never sees duplicate products.
 * @param {string} listId - Grocery list UUID.
 * @param {string} itemId - Library item UUID.
 * @param {string} name - Denormalized item name for offline display.
 * @param {string} categoryId - Denormalized category for store sorting.
 * @param {number} qty - Quantity to add.
 * @param {string} unit - Free-text unit (e.g. gram, stuks, tbsp).
 * @param {string} [recipeId] - Optional recipe UUID that contributed this line.
 * @returns {Promise<string>} The existing or new grocery item UUID.
 */
export async function addGroceryItem(listId, itemId, name, categoryId, qty, unit, recipeId) {
  /** @type {GroceryItem | undefined} */
  let existing;
  for (const item of groceryItemsMap.values()) {
    if (item.listId === listId && item.itemId === itemId) {
      existing = item;
      break;
    }
  }

  if (existing) {
    const sourceIds = parseSourceIds(existing.sourceRecipeIds);
    if (recipeId && !sourceIds.includes(recipeId)) {
      sourceIds.push(recipeId);
    }
    /** @type {GroceryItem} */
    const updated = {
      ...existing,
      qty: joinQtyText(existing.qty, qty, unit),
      sourceRecipeIds: JSON.stringify(sourceIds),
    };
    groceryItemsMap.set(existing.id, updated);
    commit('groceryItems', groceryItemsMap);
    await syncUpsert('groceryItems', updated, existing);
    return existing.id;
  }

  const id = crypto.randomUUID();
  /** @type {GroceryItem} */
  const created = {
    id,
    owner: getOwner(),
    listId,
    itemId,
    name,
    categoryId,
    qty: joinQtyText('', qty, unit),
    isChecked: false,
    checkChangeAt: '',
    sourceRecipeIds: recipeId ? JSON.stringify([recipeId]) : '[]',
  };
  groceryItemsMap.set(id, created);
  commit('groceryItems', groceryItemsMap);
  await syncUpsert('groceryItems', created, null);
  return id;
}

/**
 * Replace the quantity text of an existing grocery line.
 * Business Logic: In edit mode the shopper edits the free-text quantity
 * directly (e.g. "500 gram + 1 tbsp"), so the text is stored verbatim.
 * @param {string} id - Grocery item UUID.
 * @param {string} qty - New quantity display text.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateQty(id, qty) {
  const item = groceryItemsMap.get(id);
  if (!item) return;
  /** @type {GroceryItem} */
  const updated = { ...item, qty };
  groceryItemsMap.set(id, updated);
  commit('groceryItems', groceryItemsMap);
  await syncUpsert('groceryItems', updated, item);
}

/**
 * Toggle the checked (in-cart) state of a grocery line.
 * Business Logic: Works offline in Phase 4 through the queued check-off path;
 * locally it always updates the line immediately. Every toggle — check and
 * uncheck — stamps `checkChangeAt` so the COMPLETED section lists the most
 * recently handled lines first. The tap is queued and flushed to the server
 * separately, so a shopper in a basement store never loses a check-off.
 * @param {string} id - Grocery item UUID.
 * @param {boolean} isChecked - New checked state.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function toggleChecked(id, isChecked) {
  const item = groceryItemsMap.get(id);
  if (!item) return;
  const at = now();
  groceryItemsMap.set(id, { ...item, isChecked, checkChangeAt: at });
  commit('groceryItems', groceryItemsMap);
  enqueueCheck(id, isChecked, at);
  await flushCheckQueue();
}

/**
 * Delete a grocery line from the list.
 * @param {string} id - Grocery item UUID.
 * @returns {Promise<void>} Resolves when the line is removed.
 */
export async function removeItem(id) {
  const item = groceryItemsMap.get(id);
  if (!item) return;
  groceryItemsMap.delete(id);
  commit('groceryItems', groceryItemsMap);
  await syncDelete('groceryItems', item);
}

/**
 * Put a deleted grocery line back exactly as it was.
 * Business Logic: Undo restores the original record — including its quantity
 * text, checked state and check timestamp — which addGroceryItem() can no
 * longer do now that quantities are free text. The line was deleted on the
 * server too, so the restore is written as an upsert.
 * @param {GroceryItem} item - The captured line to restore.
 * @returns {Promise<void>} Resolves when the line is back in the list.
 */
export async function restoreGroceryItem(item) {
  if (!item || !item.id) return;
  groceryItemsMap.set(item.id, { ...item });
  commit('groceryItems', groceryItemsMap);
  await syncUpsert('groceryItems', item, null);
}

/**
 * Delete every line from a grocery list.
 * @param {string} listId - Grocery list UUID.
 * @returns {Promise<void>} Resolves when the list is cleared.
 */
export async function clearAllItems(listId) {
  /** @type {GroceryItem[]} */
  const removed = [];
  for (const [id, item] of groceryItemsMap) {
    if (item.listId === listId) {
      removed.push(item);
      groceryItemsMap.delete(id);
    }
  }
  commit('groceryItems', groceryItemsMap);
  for (const item of removed) {
    await syncDelete('groceryItems', item);
  }
}

/**
 * Add an essential library item using its default quantity and unit.
 * @param {string} listId - Grocery list UUID.
 * @param {Item} item - Library item to add.
 * @returns {Promise<string>} The grocery item UUID.
 */
export async function addEssentialItemToGrocery(listId, item) {
  return addGroceryItem(
    listId,
    item.id,
    item.name,
    item.categoryId,
    item.defaultQty,
    item.unit,
  );
}

/**
 * Remove grocery lines contributed only by one recipe.
 * Business Logic: When a recipe leaves the meal plan, its exclusive buys are
 * removed while a product shared with another recipe stays (only the recipe id
 * is stripped from sourceRecipeIds).
 * @param {string} recipeId - Recipe UUID to remove.
 * @returns {Promise<void>} Resolves when the lines are updated.
 */
export async function removeItemsByRecipeId(recipeId) {
  /** @type {{ previous: GroceryItem, next: GroceryItem }[]} */
  const changed = [];
  /** @type {GroceryItem[]} */
  const removed = [];
  for (const [id, item] of groceryItemsMap) {
    const sourceIds = parseSourceIds(item.sourceRecipeIds);
    if (!sourceIds.includes(recipeId)) continue;

    if (sourceIds.length <= 1) {
      removed.push(item);
      groceryItemsMap.delete(id);
    } else {
      const remaining = sourceIds.filter((sourceId) => sourceId !== recipeId);
      /** @type {GroceryItem} */
      const next = { ...item, sourceRecipeIds: JSON.stringify(remaining) };
      groceryItemsMap.set(id, next);
      changed.push({ previous: item, next });
    }
  }
  if (removed.length === 0 && changed.length === 0) return;
  commit('groceryItems', groceryItemsMap);

  for (const item of removed) {
    await syncDelete('groceryItems', item);
  }
  for (const change of changed) {
    await syncUpsert('groceryItems', change.next, change.previous);
  }
}

/**
 * Remove every grocery line that was added from a recipe.
 * @returns {Promise<void>} Resolves when recipe lines are removed.
 */
export async function removeAllRecipeItems() {
  /** @type {GroceryItem[]} */
  const removed = [];
  for (const [id, item] of groceryItemsMap) {
    if (parseSourceIds(item.sourceRecipeIds).length > 0) {
      removed.push(item);
      groceryItemsMap.delete(id);
    }
  }
  if (removed.length === 0) return;
  commit('groceryItems', groceryItemsMap);
  for (const item of removed) {
    await syncDelete('groceryItems', item);
  }
}

/**
 * Archive the active list and create a fresh active list.
 * Business Logic: Both halves of the swap are mirrored to PocketBase — the
 * archived list keeps its lines on the server as history, and the fresh active
 * list is created by getOrCreateActiveList().
 * @returns {Promise<GroceryList>} The new active list.
 */
export async function archiveActiveList() {
  const current = await getOrCreateActiveList();
  const previous = groceryListsMap.get(current.id);
  if (previous) {
    /** @type {GroceryList} */
    const archived = {
      ...previous,
      isActive: false,
      isArchived: true,
    };
    groceryListsMap.set(current.id, archived);
    groceryCache.listId = null;
    groceryCache.items = [];
    commit('groceryLists', groceryListsMap);
    await syncUpsert('groceryLists', archived, previous);
  }
  groceryCache.listId = null;
  groceryCache.items = [];
  return getOrCreateActiveList();
}

/* -------------------------------------------------------------------------- */
/* Meal plan                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * List all meal plan entries in the order they were planned.
 * Business Logic: The plan is an unscheduled queue of recipes to cook — the
 * oldest entry sits on top and newly added recipes append at the bottom.
 * @returns {MealPlan[]} Meal plan entries in insertion order.
 */
function listMealPlans() {
  return valuesOf(mealPlansMap);
}

/**
 * Get all meal plan entries.
 * @returns {Promise<MealPlan[]>} All meal plan entries.
 */
export async function getAllMealPlans() {
  return listMealPlans();
}

/**
 * Add a recipe to the meal plan and stamp it as recently used.
 * Business Logic: Adding a recipe is the moment it becomes "recent": the
 * recipe's usedAt drives the Recent filter in the recipe library.
 * @param {string} recipeId - Recipe UUID.
 * @param {number} servingsTarget - Target servings.
 * @returns {Promise<string>} The new meal plan entry UUID.
 */
export async function addRecipeToMealPlan(recipeId, servingsTarget) {
  const id = crypto.randomUUID();
  /** @type {MealPlan} */
  const plan = {
    id,
    owner: getOwner(),
    recipeId,
    servingsTarget: servingsTarget || 4,
    isCooked: false,
  };
  mealPlansMap.set(id, plan);
  commit('mealPlans', mealPlansMap);
  await syncUpsert('mealPlans', plan, null);

  const recipe = recipesMap.get(recipeId);
  if (recipe) {
    /** @type {Recipe} */
    const updatedRecipe = { ...recipe, usedAt: now() };
    recipesMap.set(recipeId, updatedRecipe);
    commit('recipes', recipesMap);
    await syncUpsert('recipes', updatedRecipe, recipe);
  }
  return id;
}

/**
 * Mark a meal plan entry as cooked.
 * @param {string} id - Meal plan entry UUID.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function markAsCooked(id) {
  const plan = mealPlansMap.get(id);
  if (!plan) return;
  /** @type {MealPlan} */
  const updated = { ...plan, isCooked: true };
  mealPlansMap.set(id, updated);
  commit('mealPlans', mealPlansMap);
  await syncUpsert('mealPlans', updated, plan);
}

/**
 * Remove a single meal plan entry.
 * @param {string} id - Meal plan entry UUID.
 * @returns {Promise<void>} Resolves when the entry is removed.
 */
export async function removeMealPlanEntry(id) {
  const plan = mealPlansMap.get(id);
  if (!plan) return;
  mealPlansMap.delete(id);
  commit('mealPlans', mealPlansMap);
  await syncDelete('mealPlans', plan);
}

/**
 * Get every meal plan entry joined with its recipe.
 * Business Logic: Meal Planner cards show recipe titles and categories, so the
 * join happens in memory in one pass; missing recipes stay undefined so the UI
 * can render a "Recipe deleted" placeholder instead of crashing.
 * @returns {Promise<MealPlanWithRecipe[]>} Meal plan entries with their recipe.
 */
export async function getMealPlansWithRecipes() {
  return listMealPlans().map((mealPlan) => ({
    mealPlan,
    recipe: recipesMap.get(mealPlan.recipeId),
  }));
}

/**
 * Add a recipe to the plan using the recipe's own base servings as fallback.
 * Business Logic: Used by the recipe library "Add to Plan" shortcut and by
 * meal-plan undo, which only know the recipe id and the servings target.
 * @param {string} recipeId - Recipe UUID.
 * @param {number} [servingsTarget] - Optional servings override.
 * @returns {Promise<string>} The new meal plan entry UUID.
 */
export async function addMealPlan(recipeId, servingsTarget) {
  const recipe = recipesMap.get(recipeId);
  const servings = servingsTarget || recipe?.servingsBase || 4;
  return addRecipeToMealPlan(recipeId, servings);
}

/**
 * Remove a meal plan entry (alias kept for component compatibility).
 * @param {string} id - Meal plan entry UUID.
 * @returns {Promise<void>} Resolves when the entry is removed.
 */
export async function removeMealPlan(id) {
  await removeMealPlanEntry(id);
}

/**
 * Toggle the cooked state of a meal plan entry.
 * Business Logic: Cooked meals stay visible (greyed out) so the plan keeps a
 * record of what was eaten this week.
 * @param {string} id - Meal plan entry UUID.
 * @param {boolean} isCooked - New cooked state.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function toggleMealPlanCooked(id, isCooked) {
  const plan = mealPlansMap.get(id);
  if (!plan) return;
  /** @type {MealPlan} */
  const updated = { ...plan, isCooked };
  mealPlansMap.set(id, updated);
  commit('mealPlans', mealPlansMap);
  await syncUpsert('mealPlans', updated, plan);
}

/**
 * Change the servings target of a meal plan entry.
 * @param {string} id - Meal plan entry UUID.
 * @param {number} servings - New servings target.
 * @returns {Promise<void>} Resolves when the change is saved.
 */
export async function updateServingsTarget(id, servings) {
  const plan = mealPlansMap.get(id);
  if (!plan) return;
  /** @type {MealPlan} */
  const updated = { ...plan, servingsTarget: servings };
  mealPlansMap.set(id, updated);
  commit('mealPlans', mealPlansMap);
  await syncUpsert('mealPlans', updated, plan);
}

/**
 * Remove every meal plan entry.
 * @returns {Promise<void>} Resolves when the plan is cleared.
 */
export async function clearAllMealPlans() {
  const removed = valuesOf(mealPlansMap);
  mealPlansMap.clear();
  commit('mealPlans', mealPlansMap);
  for (const plan of removed) {
    await syncDelete('mealPlans', plan);
  }
}

/* -------------------------------------------------------------------------- */
/* Authentication                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Dispatch the 'auth-changed' DOM event.
 * Business Logic: Settings and sheets re-render when the login state changes.
 * @returns {void}
 */
function dispatchAuthChange() {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('auth-changed', { bubbles: true }));
}

/**
 * Map a PocketBase user record to the app's User shape.
 * @param {unknown} record - Raw PocketBase auth record.
 * @returns {User | null} Normalised user, or null when absent.
 */
function mapUser(record) {
  if (!record || typeof record !== 'object') return null;
  const raw = /** @type {{ id?: unknown, name?: unknown, email?: unknown }} */ (record);
  const id = typeof raw.id === 'string' ? raw.id : '';
  const email = typeof raw.email === 'string' ? raw.email : '';
  const fallbackName = email ? email.split('@')[0] : '';
  const name = typeof raw.name === 'string' && raw.name ? raw.name : fallbackName || 'User';
  return { id, name, email };
}

/**
 * Get the currently logged-in user.
 * @returns {User | null} The user, or null when not logged in.
 */
export function getUser() {
  return mapUser(pbGetUser());
}

/**
 * Check whether a valid non-expired auth token exists.
 * @returns {boolean} True when logged in.
 */
export function isLoggedIn() {
  return isAuthenticated();
}

/**
 * Log in with email and password.
 * Business Logic: PocketBase keeps one shared family account; a successful
 * login restores access to the cached family data immediately and starts the
 * sync loop in the background so the login sheet closes without waiting for
 * the first download.
 * @param {string} email - Account email.
 * @param {string} password - Account password.
 * @returns {Promise<User>} The authenticated user.
 * @throws {Error} If authentication fails.
 */
export async function login(email, password) {
  const record = await pbLogin(email, password);
  const user = mapUser(record) || { id: '', name: 'User', email };
  dispatchAuthChange();
  void startSync();
  return user;
}

/**
 * Create a new account and log in automatically.
 * Business Logic: Extracts PocketBase's per-field validation message so the
 * sheet can show a useful error, then dispatches 'auth-changed'.
 * @param {string} name - Display name.
 * @param {string} email - Account email.
 * @param {string} password - Account password.
 * @returns {Promise<User>} The new user.
 * @throws {Error} If account creation fails.
 */
export async function createAccount(name, email, password) {
  try {
    const record = await pbCreateAccount(email, password, name);
    const user = mapUser(record) || { id: '', name, email };
    dispatchAuthChange();
    void startSync();
    return user;
  } catch (err) {
    const pbErr = /** @type {{ response?: { data?: Record<string, { message?: string }> } }} */ (err);
    if (pbErr && pbErr.response && pbErr.response.data) {
      const messages = Object.values(pbErr.response.data)
        .map((entry) => entry.message)
        .filter((message) => typeof message === 'string' && message.length > 0);
      const firstMessage = messages[0];
      if (firstMessage) {
        throw new Error(firstMessage, { cause: err });
      }
    }
    throw err;
  }
}

/**
 * Log out and wipe cached data from this device.
 * Business Logic: A shared family account on a shared device should not leave
 * the previous family's list in localStorage after logout. Sync is stopped
 * first so the realtime stream closes and queued check-offs are dropped instead
 * of being written into the next session.
 * @returns {void}
 */
export function logout() {
  stopSync();
  pbLogout();
  clearMemoryCollections();
  clearAllCaches();
  groceryCache.listId = null;
  groceryCache.items = [];
  markInitialized();
  for (const collection of COLLECTION_NAMES) notify(collection);
  dispatchAuthChange();
}

/**
 * Restore a previous session on boot when a stored token exists.
 * Business Logic: Being offline never blocks cached data; the token is only
 * refreshed opportunistically against the server, and a still-valid token also
 * starts the sync loop (which catches up as soon as the network allows).
 * @returns {Promise<boolean>} True when a valid session is available.
 */
export async function tryAutoRefresh() {
  const valid = await autoRefresh();
  if (valid) {
    dispatchAuthChange();
    void startSync();
  }
  return valid;
}

/* -------------------------------------------------------------------------- */
/* PocketBase sync                                                             */
/* -------------------------------------------------------------------------- */

/** localStorage key of the pending check-off queue (line id -> isChecked). */
const CHECK_QUEUE_KEY = `${CACHE_PREFIX}check-queue`;
/** Realtime bursts are coalesced: many rapid events cause one re-download. */
const REFRESH_DEBOUNCE_MS = 200;

/**
 * The eight collections that mirror a PocketBase collection, in download order.
 * Business Logic: Parents come before children (categories before items,
 * recipes before their ingredients) so joins resolve even during the first
 * download on a fresh device.
 * @type {SyncCollectionSpec[]}
 */
const SYNC_COLLECTIONS = [
  {
    local: 'categories',
    remote: 'categories',
    map: categoriesMap,
    fields: ['name', 'color', 'sortOrder'],
  },
  {
    local: 'recipeCategories',
    remote: 'recipe_categories',
    map: recipeCategoriesMap,
    fields: ['name'],
  },
  {
    local: 'items',
    remote: 'items_library',
    map: itemsMap,
    fields: ['name', 'categoryId', 'unit', 'defaultQty', 'isEssential', 'isMultiUse'],
  },
  {
    local: 'recipes',
    remote: 'recipes',
    map: recipesMap,
    fields: [
      'title',
      'recipeCategoryId',
      'prepTime',
      'servingsBase',
      'instructionsUrl',
      'notes',
      'isFavourite',
      'usedAt',
    ],
  },
  {
    local: 'recipeIngredients',
    remote: 'recipe_ingredients',
    map: recipeIngredientsMap,
    fields: ['recipeId', 'itemId', 'quantity', 'unit'],
  },
  {
    local: 'groceryLists',
    remote: 'grocery_lists',
    map: groceryListsMap,
    fields: ['name', 'isActive', 'isArchived', 'createdAt'],
  },
  {
    local: 'mealPlans',
    remote: 'meal_plans',
    map: mealPlansMap,
    fields: ['recipeId', 'servingsTarget', 'isCooked'],
  },
  {
    local: 'groceryItems',
    remote: 'grocery_items',
    map: groceryItemsMap,
    fields: [
      'listId',
      'itemId',
      'name',
      'categoryId',
      'qty',
      'isChecked',
      'checkChangeAt',
      'sourceRecipeIds',
    ],
  },
];

/** @type {SyncStatus} */
let syncStatus = 'offline';
/** Whether the browser-level sync triggers (online/offline/foreground) are wired. */
let syncListenersAttached = false;
/** Whether a full download pass is running (dedupes startup and PB_CONNECT bursts). */
let refreshAllRunning = false;
/** Whether a check-off flush is running (only one flush at a time). */
let checkFlushRunning = false;
/** Pending debounced re-downloads, keyed by local collection name. */
/** @type {Map<string, number>} */
const refreshTimers = new Map();
/** Topics already handed to the SDK — its listener map survives failed connects. */
const subscribedTopics = new Set();
/** Cached realtime listeners so a retry can never stack duplicate callbacks. */
/** @type {Map<string, (event: unknown) => void>} */
const realtimeListeners = new Map();

/**
 * Narrow the shared PocketBase client to the slice the sync engine uses.
 * @returns {PocketBaseLike} The client.
 */
function pbClient() {
  return /** @type {PocketBaseLike} */ (/** @type {unknown} */ (pbGetClient()));
}

/**
 * Report whether the device currently has a network connection.
 * @returns {boolean} False only when the browser explicitly reports offline.
 */
function isOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/**
 * Publish a sync status change to the UI.
 * Business Logic: Settings shows the live sync state, so the status is pushed
 * as a DOM event instead of being polled by every component.
 * @param {SyncStatus} status - The new status.
 * @returns {void}
 */
function setSyncStatus(status) {
  if (syncStatus === status) return;
  syncStatus = status;
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('sync-status-changed', { detail: { status } }));
}

/**
 * Read the current sync status.
 * @returns {SyncStatus} The status shown to the user.
 */
export function getSyncStatus() {
  return syncStatus;
}

/**
 * Look up the sync description of a local collection.
 * @param {string} local - Local collection name.
 * @returns {SyncCollectionSpec | undefined} The spec, if the collection is synced.
 */
function getSyncSpec(local) {
  return SYNC_COLLECTIONS.find((spec) => spec.local === local);
}

/**
 * Strip a local record down to the fields PocketBase stores.
 * Business Logic: The update API rule rejects a body that contains `owner`, and
 * the local records hold nothing else the server knows about, so the payload is
 * rebuilt from the declared field list (which also fixes the key order).
 * @param {SyncCollectionSpec} spec - Collection spec.
 * @param {BaseRecord} record - Local record.
 * @returns {Record<string, unknown>} Request body without id and owner.
 */
function buildRemoteBody(spec, record) {
  const source = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (record));
  /** @type {Record<string, unknown>} */
  const body = {};
  for (const field of spec.fields) {
    if (field in source) body[field] = source[field];
  }
  return body;
}

/**
 * Convert a PocketBase record into the local record shape.
 * Business Logic: A download replaces a whole collection, so every record is
 * rebuilt from the declared fields to keep PocketBase system fields
 * (`collectionId`, `created`, `updated`, …) out of localStorage.
 * @param {SyncCollectionSpec} spec - Collection spec.
 * @param {Record<string, unknown>} remote - Record returned by PocketBase.
 * @returns {BaseRecord | null} Local record, or null when the id is unusable.
 */
function toLocalRecord(spec, remote) {
  const id = remote.id;
  if (typeof id !== 'string' || id === '') return null;
  /** @type {Record<string, unknown>} */
  const record = { id, owner: typeof remote.owner === 'string' ? remote.owner : '' };
  for (const field of spec.fields) {
    if (field in remote) record[field] = remote[field];
  }
  return /** @type {BaseRecord} */ (/** @type {unknown} */ (record));
}

/**
 * Publish the records that were created before logging in.
 * Business Logic: A guest builds a catalogue while logged out; on the first
 * login to an empty family account those records become the shared starting
 * point instead of being wiped by the first download.
 * @param {SyncCollectionSpec} spec - Collection being downloaded.
 * @returns {Promise<boolean>} True when at least one record was uploaded.
 */
async function uploadLocalOnlyRecords(spec) {
  const localOnly = valuesOf(spec.map).filter((record) => !record.owner);
  if (localOnly.length === 0) return false;

  const pb = pbClient();
  const owner = getOwner();
  let uploaded = 0;
  for (const record of localOnly) {
    const owned = /** @type {BaseRecord} */ ({ ...record, owner });
    try {
      await pb
        .collection(spec.remote)
        .create({ id: owned.id, owner, ...buildRemoteBody(spec, owned) }, { requestKey: null });
      spec.map.set(owned.id, owned);
      uploaded++;
    } catch (err) {
      console.warn(`[Sync] Could not upload local ${spec.remote} record ${owned.id}:`, err);
    }
  }

  if (uploaded > 0) {
    persistCache(spec.local, spec.map);
    notify(spec.local);
  }
  return uploaded > 0;
}

/**
 * Download one collection and replace the local copy with the server state.
 * Business Logic: Sync never merges per record — the server list is the truth —
 * but a failed or cancelled download leaves the cached data untouched so the
 * shopper keeps a usable list. When the server collection is still empty the
 * records created before logging in are uploaded instead (see
 * uploadLocalOnlyRecords).
 * @param {SyncCollectionSpec} spec - Collection to download.
 * @returns {Promise<boolean>} True when the local copy now mirrors the server.
 */
async function downloadCollection(spec) {
  if (!isAuthenticated()) return false;

  let records;
  try {
    records = await pbClient()
      .collection(spec.remote)
      .getFullList({ batch: 500, requestKey: null });
  } catch (err) {
    console.warn(`[Sync] Download of ${spec.remote} failed:`, err);
    return false;
  }

  if (records.length === 0 && (await uploadLocalOnlyRecords(spec))) return true;

  /** @type {Map<string, BaseRecord>} */
  const next = new Map();
  for (const remote of records) {
    const record = toLocalRecord(spec, remote);
    if (record) next.set(record.id, record);
  }

  spec.map.clear();
  for (const [id, record] of next) spec.map.set(id, record);

  // A queued check-off is newer than the server value, so it is re-applied.
  if (spec.local === 'groceryItems') overlayQueuedChecks();
  if (spec.local === 'categories') await refreshCategoryCache();
  if (spec.local === 'recipeCategories') await refreshRecipeCategoryCache();

  persistCache(spec.local, spec.map);
  notify(spec.local);
  return true;
}

/**
 * Re-download a single collection after a realtime event.
 * @param {string} local - Local collection name.
 * @returns {Promise<void>} Resolves when the refresh finished.
 */
async function refreshCollection(local) {
  const spec = getSyncSpec(local);
  if (!spec) return;
  setSyncStatus('syncing');
  const ok = await downloadCollection(spec);
  if (ok) {
    setSyncStatus('synced');
    await flushCheckQueue();
  } else {
    setSyncStatus(isOnline() ? 'error' : 'offline');
  }
}

/**
 * Queue a debounced re-download of one collection.
 * Business Logic: PocketBase emits one realtime event per record change and a
 * recipe edit touches a dozen rows, so events are coalesced into a single
 * download about 200 ms after the burst goes quiet.
 * @param {string} local - Local collection name.
 * @returns {void}
 */
function scheduleRefresh(local) {
  const pending = refreshTimers.get(local);
  if (pending !== undefined) window.clearTimeout(pending);
  refreshTimers.set(
    local,
    window.setTimeout(() => {
      refreshTimers.delete(local);
      void refreshCollection(local);
    }, REFRESH_DEBOUNCE_MS),
  );
}

/**
 * Download every synced collection.
 * Business Logic: Runs on startup, on reconnect (PB_CONNECT), when the device
 * comes back online and when the app returns to the foreground, so a device
 * that missed events while asleep catches up in one pass.
 * @returns {Promise<boolean>} True when every collection downloaded cleanly.
 */
async function refreshAll() {
  if (!isAuthenticated()) {
    setSyncStatus('offline');
    return false;
  }
  if (refreshAllRunning) return false;

  refreshAllRunning = true;
  setSyncStatus('syncing');
  let complete = true;
  try {
    for (const spec of SYNC_COLLECTIONS) {
      const ok = await downloadCollection(spec);
      if (!ok) complete = false;
    }
  } finally {
    refreshAllRunning = false;
  }

  if (complete) setSyncStatus('synced');
  else setSyncStatus(isOnline() ? 'error' : 'offline');
  return complete;
}

/**
 * React to a realtime (re)connect.
 * Business Logic: PocketBase emits PB_CONNECT after every successful connect,
 * including the automatic reconnect after the network dropped. The SDK keeps
 * our subscriptions, so catching up is one full download plus a queue flush.
 * @returns {void}
 */
function handleRealtimeConnect() {
  void resumeSync();
}

/**
 * Get the cached realtime listener of one collection.
 * Business Logic: Re-subscribing hands the SDK the same function instance, so a
 * retry after a failed connect can never stack two listeners on one topic.
 * @param {string} local - Local collection name.
 * @returns {(event: unknown) => void} Listener that schedules a re-download.
 */
function realtimeListenerFor(local) {
  const cached = realtimeListeners.get(local);
  if (cached) return cached;
  /** @type {(event: unknown) => void} */
  const listener = () => {
    scheduleRefresh(local);
  };
  realtimeListeners.set(local, listener);
  return listener;
}

/**
 * Subscribe to the realtime topic of every synced collection.
 * Business Logic: The SDK registers a listener in its subscription table and
 * only then opens the EventSource, and it keeps that listener when the connect
 * fails (it retries in the background and re-attaches every listener on the
 * next PB_CONNECT). A topic is therefore marked as subscribed *before* the call
 * is awaited: otherwise each retry after a failed connect would push a second
 * listener onto the same topic. A later trigger (online, foreground, PB_CONNECT)
 * only has to reopen the connection.
 * @returns {Promise<boolean>} True when the realtime stream is connected.
 */
async function subscribeRealtime() {
  if (!isAuthenticated()) return false;
  const pb = pbClient();
  try {
    if (!subscribedTopics.has('PB_CONNECT')) {
      subscribedTopics.add('PB_CONNECT');
      await pb.realtime.subscribe('PB_CONNECT', handleRealtimeConnect);
    }
    for (const spec of SYNC_COLLECTIONS) {
      const topic = `${spec.remote}/*`;
      if (subscribedTopics.has(topic)) continue;
      subscribedTopics.add(topic);
      await pb.realtime.subscribe(topic, realtimeListenerFor(spec.local));
    }
    if (!pb.realtime.isConnected) await pb.realtime.connect();
    return pb.realtime.isConnected;
  } catch (err) {
    console.warn('[Sync] Realtime subscribe failed (offline?):', err);
    return false;
  }
}

/**
 * Wire the browser triggers that bring sync back.
 * Business Logic: A PWA is suspended in the background and loses its network
 * without notice, so coming back online and returning to the foreground are the
 * moments where subscriptions and data are renewed.
 * @returns {void}
 */
function attachSyncListeners() {
  if (syncListenersAttached || typeof window === 'undefined') return;
  syncListenersAttached = true;
  window.addEventListener('online', () => {
    void resumeSync();
  });
  window.addEventListener('offline', () => {
    setSyncStatus('offline');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void resumeSync();
  });
}

/**
 * Renew subscriptions and re-download everything.
 * Business Logic: Shared by startup, reconnect, coming online and returning to
 * the foreground — the four moments the local cache may be behind the family.
 * @returns {Promise<void>} Resolves when the catch-up pass finished.
 */
async function resumeSync() {
  if (!isAuthenticated()) {
    setSyncStatus('offline');
    return;
  }
  await subscribeRealtime();
  await refreshAll();
  await flushCheckQueue();
}

/**
 * Start syncing with PocketBase.
 * Business Logic: Called whenever a session becomes available (boot with a
 * stored token, login, account creation). It never blocks the app: cached data
 * renders first and the first download fills in the rest.
 * @returns {Promise<void>} Resolves when the first catch-up pass finished.
 */
export async function startSync() {
  if (typeof window === 'undefined') return;
  attachSyncListeners();
  await resumeSync();
}

/**
 * Stop syncing and drop queued check-offs.
 * Business Logic: Logout clears the device, so the realtime stream is closed
 * and the pending check-offs of the previous family are discarded instead of
 * being written into the next session.
 * @returns {void}
 */
export function stopSync() {
  if (typeof window !== 'undefined') {
    for (const timer of refreshTimers.values()) window.clearTimeout(timer);
  }
  refreshTimers.clear();
  clearCheckQueue();
  subscribedTopics.clear();
  try {
    void pbClient().realtime.unsubscribe();
  } catch (err) {
    console.warn('[Sync] Could not close the realtime stream:', err);
  }
  setSyncStatus('offline');
}

/**
 * Read the HTTP status of a failed PocketBase request.
 * @param {unknown} err - Error thrown by the SDK.
 * @returns {number} HTTP status, or 0 when the request never reached the server.
 */
function getErrorStatus(err) {
  const candidate = /** @type {{ status?: unknown }} */ (err);
  return candidate && typeof candidate.status === 'number' ? candidate.status : 0;
}

/**
 * Create or patch one record on PocketBase.
 * Business Logic: A record that exists locally but not on the server (created
 * offline, restored by undo, or seeded before the first login) answers 404 to a
 * patch, so the write falls back to a create that reuses the same client id.
 * @param {SyncCollectionSpec} spec - Target collection.
 * @param {BaseRecord} record - Local record to store.
 * @returns {Promise<void>} Resolves when the server holds the record.
 */
async function sendUpsert(spec, record) {
  const pb = pbClient();
  const body = buildRemoteBody(spec, record);
  try {
    await pb.collection(spec.remote).update(record.id, body, { requestKey: null });
  } catch (err) {
    if (getErrorStatus(err) !== 404) throw err;
    await pb
      .collection(spec.remote)
      .create({ id: record.id, owner: record.owner || getOwner(), ...body }, { requestKey: null });
  }
}

/**
 * Delete one record on PocketBase.
 * Business Logic: A 404 means another device already deleted it, which is the
 * outcome this device wanted, so only real errors are reported.
 * @param {SyncCollectionSpec} spec - Target collection.
 * @param {string} id - Record id.
 * @returns {Promise<void>} Resolves when the record is gone from the server.
 */
async function sendDelete(spec, id) {
  try {
    await pbClient().collection(spec.remote).delete(id, { requestKey: null });
  } catch (err) {
    if (getErrorStatus(err) !== 404) throw err;
  }
}

/**
 * Tell the UI that a change could not be saved.
 * Business Logic: The snackbar shows "Not saved" so the shopper knows the tap
 * was rolled back instead of trusting a line that will never reach the family.
 * @param {string} collection - Local collection whose write failed.
 * @returns {void}
 */
function dispatchSyncFailed(collection) {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('sync-failed', { detail: { collection } }));
}

/**
 * Mirror a local create/update to PocketBase and roll back when it fails.
 * Business Logic: The screen is updated first so the app feels instant. When
 * the server refuses the write, or the device is offline, the previous record
 * is put back so the list never drifts away from the family's data.
 * @param {string} collection - Local collection name.
 * @param {BaseRecord} record - Record as it is after the local change.
 * @param {BaseRecord | null} previous - Record before the change (null for a new record).
 * @returns {Promise<void>} Resolves when saved, or when running without a session.
 * @throws {Error} When the server rejected the write (after rolling back).
 */
async function syncUpsert(collection, record, previous) {
  const spec = getSyncSpec(collection);
  if (!spec || !isAuthenticated()) return;
  try {
    await sendUpsert(spec, record);
  } catch (err) {
    rollbackRecord(spec, record.id, previous);
    dispatchSyncFailed(collection);
    throw err;
  }
}

/**
 * Mirror a local delete to PocketBase and restore the record when it fails.
 * @param {string} collection - Local collection name.
 * @param {BaseRecord} record - The record as it was before it was deleted.
 * @returns {Promise<void>} Resolves when deleted, or when running without a session.
 * @throws {Error} When the server rejected the delete (after restoring the record).
 */
async function syncDelete(collection, record) {
  const spec = getSyncSpec(collection);
  if (!spec || !isAuthenticated()) return;
  try {
    await sendDelete(spec, record.id);
  } catch (err) {
    rollbackRecord(spec, record.id, record);
    dispatchSyncFailed(collection);
    throw err;
  }
}

/**
 * Put a single record back the way it was before a failed write.
 * Business Logic: Rolling back only touches the affected record, so work done
 * in the meantime on other lines survives the failure.
 * @param {SyncCollectionSpec} spec - Collection spec.
 * @param {string} id - Record id that failed.
 * @param {BaseRecord | null} previous - Record to restore, or null to remove it.
 * @returns {void}
 */
function rollbackRecord(spec, id, previous) {
  if (previous) spec.map.set(id, previous);
  else spec.map.delete(id);
  if (spec.local === 'categories') void refreshCategoryCache();
  if (spec.local === 'recipeCategories') void refreshRecipeCategoryCache();
  commit(spec.local, spec.map);
}

/**
 * Read the pending check-off queue.
 * Business Logic: Checking lines off is the one write that must work offline,
 * so the queue maps a line id to the state the shopper wants plus the tap
 * timestamp. Queues written by an earlier build held a bare boolean, which is
 * still accepted so an upgrade never loses a pending tap.
 * @returns {Record<string, CheckQueueEntry>} Pending line id -> queued check-off.
 */
function readCheckQueue() {
  try {
    const raw = localStorage.getItem(CHECK_QUEUE_KEY);
    if (!raw) return {};
    const parsed = /** @type {unknown} */ (JSON.parse(raw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    /** @type {Record<string, CheckQueueEntry>} */
    const queue = {};
    const entries = Object.entries(/** @type {Record<string, unknown>} */ (parsed));
    for (const [id, value] of entries) {
      if (typeof value === 'boolean') {
        queue[id] = { isChecked: value, at: '' };
        continue;
      }
      if (!value || typeof value !== 'object') continue;
      const entry = /** @type {{ isChecked?: unknown, at?: unknown }} */ (value);
      if (typeof entry.isChecked !== 'boolean') continue;
      queue[id] = { isChecked: entry.isChecked, at: typeof entry.at === 'string' ? entry.at : '' };
    }
    return queue;
  } catch {
    return {};
  }
}

/**
 * Persist the pending check-off queue.
 * @param {Record<string, CheckQueueEntry>} queue - Pending line id -> queued check-off.
 * @returns {void}
 */
function writeCheckQueue(queue) {
  try {
    if (Object.keys(queue).length === 0) {
      localStorage.removeItem(CHECK_QUEUE_KEY);
      return;
    }
    localStorage.setItem(CHECK_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Storage unavailable — the optimistic local state still works.
  }
}

/**
 * Drop every pending check-off.
 * @returns {void}
 */
function clearCheckQueue() {
  try {
    localStorage.removeItem(CHECK_QUEUE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Remember that one line was checked or unchecked locally.
 * @param {string} id - Grocery item UUID.
 * @param {boolean} isChecked - The state the shopper wants on the server.
 * @param {string} at - ISO timestamp of the tap.
 * @returns {void}
 */
function enqueueCheck(id, isChecked, at) {
  const queue = readCheckQueue();
  queue[id] = { isChecked, at };
  writeCheckQueue(queue);
}

/**
 * Re-apply pending check-offs on top of freshly downloaded lines.
 * Business Logic: A queued tap is newer than the server value, so it must win
 * until the queue has been flushed — both its state and its timestamp, which is
 * what keeps the COMPLETED section in the order the shopper tapped.
 * @returns {void}
 */
function overlayQueuedChecks() {
  const entries = Object.entries(readCheckQueue());
  for (const [id, entry] of entries) {
    const item = groceryItemsMap.get(id);
    if (!item) continue;
    groceryItemsMap.set(id, {
      ...item,
      isChecked: entry.isChecked,
      checkChangeAt: entry.at || item.checkChangeAt,
    });
  }
}

/**
 * Remove one pending check-off after the server accepted it.
 * Business Logic: The shopper may tap the same line again while the request is
 * in flight, so an entry is only dropped when it still holds the value that was
 * sent — otherwise the newer tap would be lost.
 * @param {string} id - Grocery item UUID.
 * @param {CheckQueueEntry} [sent] - The entry that was written, when known.
 * @returns {void}
 */
function dropQueuedCheck(id, sent) {
  const queue = readCheckQueue();
  const current = queue[id];
  if (sent && current && (current.isChecked !== sent.isChecked || current.at !== sent.at)) return;
  delete queue[id];
  writeCheckQueue(queue);
}

/**
 * Push queued check-offs to PocketBase, one line at a time.
 * Business Logic: Only one flush runs at a time and it stops on the first
 * network error, keeping the remaining entries for the next trigger (toggle,
 * startup, coming online, foreground). A 404 means the line was deleted on the
 * server, so that entry is dropped instead of retried forever.
 * @returns {Promise<void>} Resolves when the queue is empty or sending stopped.
 */
async function flushCheckQueue() {
  if (checkFlushRunning || !isAuthenticated()) return;
  const queue = readCheckQueue();
  const ids = Object.keys(queue);
  if (ids.length === 0) return;

  checkFlushRunning = true;
  const pb = pbClient();
  try {
    for (const id of ids) {
      const entry = queue[id];
      try {
        await pb
          .collection('grocery_items')
          .update(id, { isChecked: entry.isChecked, checkChangeAt: entry.at }, { requestKey: null });
      } catch (err) {
        if (getErrorStatus(err) === 404) {
          dropQueuedCheck(id);
          continue;
        }
        setSyncStatus(isOnline() ? 'error' : 'offline');
        return;
      }
      dropQueuedCheck(id, entry);
    }
    setSyncStatus('synced');
  } finally {
    checkFlushRunning = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Boot, cache loading and the non-destructive Dexie backup import             */
/* -------------------------------------------------------------------------- */

/**
 * Names of every collection the store persists and announces.
 * @type {string[]}
 */
const COLLECTION_NAMES = [
  'items',
  'categories',
  'recipeCategories',
  'recipes',
  'recipeIngredients',
  'groceryLists',
  'groceryItems',
  'mealPlans',
];

/**
 * Empty every in-memory collection and rebuild derived caches.
 * Business Logic: Used by logout and reset so no stale family data lingers in
 * memory; the Maps stay the single source of truth for all reads.
 * @returns {void}
 */
function clearMemoryCollections() {
  itemsMap.clear();
  categoriesMap.clear();
  recipeCategoriesMap.clear();
  recipesMap.clear();
  recipeIngredientsMap.clear();
  groceryListsMap.clear();
  groceryItemsMap.clear();
  mealPlansMap.clear();
  categoryCache.byId.clear();
  categoryCache.byName.clear();
  recipeCategoryCache.byId.clear();
  recipeCategoryCache.byName.clear();
}

/**
 * Mark the one-time import/seed step as complete.
 * Business Logic: Prevents re-importing old IndexedDB data after a reset or
 * logout, while still allowing an explicit backup restore later.
 * @returns {void}
 */
function markInitialized() {
  try {
    localStorage.setItem(INITIALIZED_KEY, '1');
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Check whether the one-time import/seed step has already run.
 * @returns {boolean} True when the store has been initialised before.
 */
function isInitialized() {
  try {
    return localStorage.getItem(INITIALIZED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Load all cached collections from localStorage into memory.
 * Business Logic: Runs synchronously at module evaluation so the first render
 * already has data and never flashes an empty screen.
 * @returns {void}
 */
function loadCachedCollections() {
  loadCache('items', itemsMap);
  loadCache('categories', categoriesMap);
  loadCache('recipeCategories', recipeCategoriesMap);
  loadCache('recipes', recipesMap);
  loadCache('recipeIngredients', recipeIngredientsMap);
  loadCache('groceryLists', groceryListsMap);
  loadCache('groceryItems', groceryItemsMap);
  loadCache('mealPlans', mealPlansMap);
  migrateCachedCollections();
}

/* -------------------------------------------------------------------------- */
/* Schema migration of cached records                                          */
/* -------------------------------------------------------------------------- */

/**
 * Read the cached-record schema marker from localStorage.
 * @returns {string} The stored schema version, or '' when none is set.
 */
function readSchemaVersion() {
  try {
    return localStorage.getItem(SCHEMA_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * View a cached record as an untyped key/value bag.
 * Business Logic: Records restored from an older cache can carry fields that
 * no longer exist on the typedefs, so migration reads them loosely.
 * @param {unknown} record - Cached record of any shape.
 * @returns {Record<string, unknown>} The record with untyped keys.
 */
function asLegacyRecord(record) {
  return record && typeof record === 'object' ? /** @type {Record<string, unknown>} */ (record) : {};
}

/**
 * Normalise a cached category to the current shape (drops updatedAt).
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {Category} Category in the current shape.
 */
function migrateCategory(id, record) {
  const raw = asLegacyRecord(record);
  return {
    id,
    owner: asString(raw.owner),
    name: asString(raw.name, 'Unnamed'),
    color: asString(raw.color, '#bfc9c1'),
    sortOrder: asNumber(raw.sortOrder, 0),
  };
}

/**
 * Normalise a cached recipe category to the current shape (drops updatedAt).
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {RecipeCategory} Recipe category in the current shape.
 */
function migrateRecipeCategory(id, record) {
  const raw = asLegacyRecord(record);
  return { id, owner: asString(raw.owner), name: asString(raw.name, 'Unnamed') };
}

/**
 * Normalise a cached item: unitId becomes unit, updatedAt is dropped.
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {Item} Item in the current shape.
 */
function migrateItem(id, record) {
  const raw = asLegacyRecord(record);
  return {
    id,
    owner: asString(raw.owner),
    name: asString(raw.name, 'Unnamed'),
    categoryId: asString(raw.categoryId),
    unit: asString(raw.unit) || asString(raw.unitId) || 'stuks',
    defaultQty: asNumber(raw.defaultQty, 1),
    isEssential: asBoolean(raw.isEssential),
    isMultiUse: asBoolean(raw.isMultiUse),
  };
}

/**
 * Normalise a cached recipe: adds usedAt, drops updatedAt.
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {Recipe} Recipe in the current shape.
 */
function migrateRecipe(id, record) {
  const raw = asLegacyRecord(record);
  /** @type {Recipe} */
  const recipe = {
    id,
    owner: asString(raw.owner),
    title: asString(raw.title, 'Untitled'),
    recipeCategoryId: asString(raw.recipeCategoryId, 'uncategorized'),
    prepTime: asNumber(raw.prepTime, 0),
    servingsBase: asNumber(raw.servingsBase, 4),
    instructionsUrl: asString(raw.instructionsUrl),
    notes: asString(raw.notes),
    usedAt: asString(raw.usedAt),
  };
  if (typeof raw.isFavourite === 'boolean') recipe.isFavourite = raw.isFavourite;
  return recipe;
}

/**
 * Normalise a cached recipe ingredient: unitId becomes unit, updatedAt dropped.
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {RecipeIngredient} Ingredient in the current shape.
 */
function migrateRecipeIngredient(id, record) {
  const raw = asLegacyRecord(record);
  return {
    id,
    owner: asString(raw.owner),
    recipeId: asString(raw.recipeId),
    itemId: asString(raw.itemId),
    quantity: asNumber(raw.quantity, 1),
    unit: asString(raw.unit) || asString(raw.unitId) || 'pcs',
  };
}

/**
 * Normalise a cached grocery list (drops updatedAt, keeps createdAt).
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {GroceryList} Grocery list in the current shape.
 */
function migrateGroceryList(id, record) {
  const raw = asLegacyRecord(record);
  return {
    id,
    owner: asString(raw.owner),
    name: asString(raw.name, 'Weekly Shop'),
    isActive: asBoolean(raw.isActive),
    isArchived: asBoolean(raw.isArchived),
    createdAt: asString(raw.createdAt) || now(),
  };
}

/**
 * Normalise a cached grocery line: numeric qty + unit become display text.
 * Business Logic: A v2 line stored `qty: 300, unit: 'gram'`; the v3 line must
 * read "300 g", so the old pair is folded into one formatted string and both
 * legacy fields disappear. An existing check timestamp is kept.
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {GroceryItem} Grocery line in the current shape.
 */
function migrateGroceryItem(id, record) {
  const raw = asLegacyRecord(record);
  const isChecked = asBoolean(raw.isChecked);
  const qty = typeof raw.qty === 'number'
    ? formatQty(raw.qty, asString(raw.unit)).trim()
    : asString(raw.qty);
  return {
    id,
    owner: asString(raw.owner),
    listId: asString(raw.listId),
    itemId: asString(raw.itemId),
    name: asString(raw.name, 'Unnamed'),
    categoryId: asString(raw.categoryId),
    qty,
    isChecked,
    checkChangeAt: asString(raw.checkChangeAt) || (isChecked ? asString(raw.updatedAt) : ''),
    sourceRecipeIds: asString(raw.sourceRecipeIds, '[]'),
  };
}

/**
 * Normalise a cached meal plan entry (drops the removed date column).
 * @param {string} id - Record id.
 * @param {unknown} record - Cached record.
 * @returns {MealPlan} Meal plan entry in the current shape.
 */
function migrateMealPlan(id, record) {
  const raw = asLegacyRecord(record);
  return {
    id,
    owner: asString(raw.owner),
    recipeId: asString(raw.recipeId),
    servingsTarget: asNumber(raw.servingsTarget, 4),
    isCooked: asBoolean(raw.isCooked),
  };
}

/**
 * Upgrade every cached collection in place to the current record shape.
 * Business Logic: Devices already hold the family's lists, recipes and items
 * under the same cache keys, so upgrading must not wipe that offline data.
 * Each record is re-normalised once — the schema marker stops the pass running
 * again on every boot — and the dead `storeLayouts` key is deleted.
 * @returns {void}
 */
function migrateCachedCollections() {
  if (readSchemaVersion() === SCHEMA_VERSION) return;

  for (const [id, record] of categoriesMap) categoriesMap.set(id, migrateCategory(id, record));
  for (const [id, record] of recipeCategoriesMap) {
    recipeCategoriesMap.set(id, migrateRecipeCategory(id, record));
  }
  for (const [id, record] of itemsMap) itemsMap.set(id, migrateItem(id, record));
  for (const [id, record] of recipesMap) recipesMap.set(id, migrateRecipe(id, record));
  for (const [id, record] of recipeIngredientsMap) {
    recipeIngredientsMap.set(id, migrateRecipeIngredient(id, record));
  }
  for (const [id, record] of groceryListsMap) groceryListsMap.set(id, migrateGroceryList(id, record));
  for (const [id, record] of groceryItemsMap) {
    groceryItemsMap.set(id, migrateGroceryItem(id, record));
  }
  for (const [id, record] of mealPlansMap) mealPlansMap.set(id, migrateMealPlan(id, record));

  persistCache('items', itemsMap);
  persistCache('categories', categoriesMap);
  persistCache('recipeCategories', recipeCategoriesMap);
  persistCache('recipes', recipesMap);
  persistCache('recipeIngredients', recipeIngredientsMap);
  persistCache('groceryLists', groceryListsMap);
  persistCache('groceryItems', groceryItemsMap);
  persistCache('mealPlans', mealPlansMap);

  try {
    localStorage.removeItem(cacheKey('storeLayouts'));
    localStorage.setItem(SCHEMA_KEY, SCHEMA_VERSION);
  } catch {
    // Storage unavailable — the maps are still correct for this session.
  }
}

/**
 * Minimal read-only view of a legacy Dexie table.
 * @typedef {object} LegacyTable
 * @property {() => Promise<unknown[]>} toArray - Reads every record.
 */

/**
 * Minimal read-only view of the legacy Dexie database.
 * @typedef {object} LegacyDatabase
 * @property {LegacyTable} items - Legacy items table.
 * @property {LegacyTable} categories - Legacy categories table.
 * @property {LegacyTable} recipeCategories - Legacy recipe categories table.
 * @property {LegacyTable} units - Legacy units table.
 * @property {LegacyTable} recipes - Legacy recipes table.
 * @property {LegacyTable} recipeIngredients - Legacy recipe ingredients table.
 * @property {LegacyTable} groceryLists - Legacy grocery lists table.
 * @property {LegacyTable} groceryItems - Legacy grocery items table.
 * @property {LegacyTable} mealPlans - Legacy meal plans table.
 */

/**
 * Coerce an unknown value to a string.
 * Business Logic: Legacy records are read as unknown JSON, so normalising each
 * field keeps the imported data type-safe without trusting old shapes.
 * @param {unknown} value - Value to inspect.
 * @param {string} [fallback] - Value used when not a string.
 * @returns {string} The string value or fallback.
 */
function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Coerce an unknown value to a finite number.
 * @param {unknown} value - Value to inspect.
 * @param {number} [fallback] - Value used when not a finite number.
 * @returns {number} The number value or fallback.
 */
function asNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Coerce an unknown value to a strict boolean.
 * @param {unknown} value - Value to inspect.
 * @returns {boolean} True only when the value is boolean true.
 */
function asBoolean(value) {
  return value === true;
}

/**
 * Read every row from a legacy Dexie table.
 * Business Logic: Wrapped in try/catch so a missing or corrupt IndexedDB table
 * never blocks app boot; the store simply treats it as empty.
 * @param {LegacyTable | undefined} table - Legacy table handle.
 * @returns {Promise<Record<string, unknown>[]>} Rows as plain objects.
 */
async function readLegacyTable(table) {
  if (!table || typeof table.toArray !== 'function') return [];
  try {
    const rows = await table.toArray();
    return rows
      .filter((row) => !!row && typeof row === 'object')
      .map((row) => /** @type {Record<string, unknown>} */ (row));
  } catch {
    return [];
  }
}

/**
 * Build a lookup of legacy unit UUIDs to plain unit names.
 * Business Logic: An older schema stored unit foreign keys as UUIDs; mapping
 * them to free-text names keeps unit fields readable after import.
 * @param {Record<string, unknown>[]} unitRows - Legacy unit rows.
 * @returns {Map<string, string>} Unit name keyed by legacy unit id.
 */
function buildUnitNameMap(unitRows) {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const row of unitRows) {
    const id = asString(row.id);
    const name = asString(row.name);
    if (id && name) map.set(id, name);
  }
  return map;
}

/**
 * Import pre-upgrade data from IndexedDB without modifying it.
 * Business Logic: Reads the legacy Dexie tables read-only, skips soft-deleted
 * rows, strips sync-only fields and fills the in-memory Maps. Dexie is never
 * cleared or rewritten, so it remains a recoverable offline backup.
 * @returns {Promise<number>} Number of records imported.
 */
async function importFromDexie() {
  /** @type {LegacyDatabase} */
  let legacyDb;
  try {
    const module = await import('./db.js');
    legacyDb = /** @type {{ db: LegacyDatabase }} */ (/** @type {unknown} */ (module)).db;
  } catch (err) {
    console.warn('[Store] Could not open Dexie backup for import:', err);
    return 0;
  }

  const unitNameById = buildUnitNameMap(await readLegacyTable(legacyDb.units));
  let count = 0;

  for (const row of await readLegacyTable(legacyDb.categories)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    categoriesMap.set(id, {
      id,
      owner: asString(row.owner),
      name: asString(row.name, 'Unnamed'),
      color: asString(row.color, '#bfc9c1'),
      sortOrder: asNumber(row.sortOrder, 0),
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.recipeCategories)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    recipeCategoriesMap.set(id, {
      id,
      owner: asString(row.owner),
      name: asString(row.name, 'Unnamed'),
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.items)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    const rawUnit = asString(row.unitId);
    itemsMap.set(id, {
      id,
      owner: asString(row.owner),
      name: asString(row.name, 'Unnamed'),
      categoryId: asString(row.categoryId),
      unit: unitNameById.get(rawUnit) || rawUnit || 'stuks',
      defaultQty: asNumber(row.defaultQty, 1),
      isEssential: asBoolean(row.isEssential),
      isMultiUse: asBoolean(row.isMultiUse),
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.recipes)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    /** @type {Recipe} */
    const recipe = {
      id,
      owner: asString(row.owner),
      title: asString(row.title, 'Untitled'),
      recipeCategoryId: asString(row.recipeCategoryId) || asString(row.categoryId, 'uncategorized'),
      prepTime: asNumber(row.prepTime, 0),
      servingsBase: asNumber(row.servingsBase, 4),
      instructionsUrl: asString(row.instructionsUrl),
      notes: asString(row.notes),
      usedAt: '',
    };
    if (typeof row.isFavourite === 'boolean') recipe.isFavourite = row.isFavourite;
    recipesMap.set(id, recipe);
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.recipeIngredients)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    const rawUnit = asString(row.unitId);
    recipeIngredientsMap.set(id, {
      id,
      owner: asString(row.owner),
      recipeId: asString(row.recipeId),
      itemId: asString(row.itemId),
      quantity: asNumber(row.quantity, 1),
      unit: unitNameById.get(rawUnit) || rawUnit || 'pcs',
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.groceryLists)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    groceryListsMap.set(id, {
      id,
      owner: asString(row.owner),
      name: asString(row.name, 'Weekly Shop'),
      isActive: asBoolean(row.isActive),
      isArchived: asBoolean(row.isArchived),
      createdAt: asString(row.createdAt) || now(),
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.groceryItems)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    const rawUnit = asString(row.unit);
    const unit = unitNameById.get(rawUnit) || rawUnit;
    const isChecked = asBoolean(row.isChecked);
    groceryItemsMap.set(id, {
      id,
      owner: asString(row.owner),
      listId: asString(row.listId),
      itemId: asString(row.itemId),
      name: asString(row.name, 'Unnamed'),
      categoryId: asString(row.categoryId),
      qty: formatQty(asNumber(row.qty, 1), unit),
      isChecked,
      checkChangeAt: isChecked ? asString(row.updatedAt) || now() : '',
      sourceRecipeIds: asString(row.sourceRecipeIds, '[]'),
    });
    count++;
  }

  for (const row of await readLegacyTable(legacyDb.mealPlans)) {
    if (asBoolean(row.isDeleted)) continue;
    const id = asString(row.id);
    if (!id) continue;
    mealPlansMap.set(id, {
      id,
      owner: asString(row.owner),
      recipeId: asString(row.recipeId),
      servingsTarget: asNumber(row.servingsTarget, 4),
      isCooked: asBoolean(row.isCooked),
    });
    count++;
  }

  persistCache('items', itemsMap);
  persistCache('categories', categoriesMap);
  persistCache('recipeCategories', recipeCategoriesMap);
  persistCache('recipes', recipesMap);
  persistCache('recipeIngredients', recipeIngredientsMap);
  persistCache('groceryLists', groceryListsMap);
  persistCache('groceryItems', groceryItemsMap);
  persistCache('mealPlans', mealPlansMap);

  return count;
}

/**
 * Initialise the store on app boot.
 * Business Logic: First run imports the legacy IndexedDB data once; if that is
 * empty the default categories and catalogue are seeded. Later boots trust the
 * localStorage cache (even when empty after a reset) and only rebuild caches.
 * @returns {Promise<void>} Resolves when the store is ready.
 */
export async function initStore() {
  if (isInitialized()) {
    await refreshCategoryCache();
    await refreshRecipeCategoryCache();
    return;
  }

  const imported = await importFromDexie();
  if (imported === 0) {
    await seedCategories();
    await seedRecipeCategories();
    await seedItems();
  } else {
    await refreshCategoryCache();
    await refreshRecipeCategoryCache();
  }
  markInitialized();
  for (const collection of COLLECTION_NAMES) notify(collection);
}

/**
 * Restore all data from the untouched IndexedDB backup.
 * Business Logic: Explicit recovery path for users who want their pre-upgrade
 * data back; replaces the Maps and cache without rewriting Dexie itself.
 * @returns {Promise<number>} Number of records restored.
 */
export async function restoreFromDexieBackup() {
  clearMemoryCollections();
  const count = await importFromDexie();
  await refreshCategoryCache();
  await refreshRecipeCategoryCache();
  markInitialized();
  for (const collection of COLLECTION_NAMES) notify(collection);
  return count;
}

/**
 * Reset all collections to the default seeded state.
 * Business Logic: Settings "Reset to defaults" removes this device's data and
 * restores the default categories and item catalogue. On a synced family
 * account the server stays the source of truth: sync is stopped while the local
 * copy is rebuilt and restarted afterwards, so the family's records come back
 * on the next download (and on an empty server the fresh defaults are uploaded).
 * @returns {Promise<void>} Resolves when defaults are restored.
 */
export async function resetAllData() {
  stopSync();
  clearMemoryCollections();
  clearAllCaches();
  markInitialized();
  await seedCategories();
  await seedRecipeCategories();
  await seedItems();
  for (const collection of COLLECTION_NAMES) notify(collection);
  void startSync();
}

// Load cached data synchronously so the first render has data immediately.
loadCachedCollections();
