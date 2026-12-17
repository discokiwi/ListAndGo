// @ts-nocheck -- test harness: stubs browser globals and the PocketBase SDK
/* eslint-disable jsdoc/require-jsdoc -- throwing test stubs have no business logic to document */
/**
 * Smoke test for the List&GO sync engine in `js/store.js`.
 * Business Logic: The sync engine is the only code that talks to PocketBase, and
 * its hardest behaviour (offline check-off queue, reconnect flush, rollback on a
 * rejected write, realtime coalescing) cannot be checked without a server. This
 * script boots the real store module in Node against a fake in-memory PocketBase
 * so those paths are verified in one command: `node tests/sync-smoke.mjs`.
 */
import assert from 'node:assert/strict';

/* ------------------------------ browser stubs ----------------------------- */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
  clear: () => memory.clear(),
  key: (i) => [...memory.keys()][i] ?? null,
  get length() { return memory.size; },
};

class StubTarget {
  constructor() { this.listeners = new Map(); this.events = []; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener() {}
  dispatchEvent(event) {
    this.events.push(event);
    for (const fn of this.listeners.get(event.type) ?? []) fn(event);
    return true;
  }
}

globalThis.document = Object.assign(new StubTarget(), { visibilityState: 'visible' });
globalThis.window = Object.assign(new StubTarget(), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (id) => clearTimeout(id),
});

let deviceOnline = true;
Object.defineProperty(globalThis, 'navigator', {
  value: { get onLine() { return deviceOnline; } },
  configurable: true,
});

// Dexie is only touched by the legacy backup import, which this test skips.
globalThis.Dexie = class {
  version() { return this; }
  stores() { return this; }
  table() { return { toArray: async () => [] }; }
};

/* --------------------------- fake PocketBase SDK -------------------------- */
const server = { online: true, collections: new Map() };

class FakeResponseError extends Error {
  constructor(status) { super(`HTTP ${status}`); this.status = status; }
}

function rowsOf(name) {
  if (!server.collections.has(name)) server.collections.set(name, new Map());
  return server.collections.get(name);
}

const authState = { token: '', model: null };
const realtimeState = { subs: [], listeners: new Map(), connected: false };
const downloadCounts = new Map();
const downloadCount = (name) => downloadCounts.get(name) ?? 0;

class FakeCollection {
  constructor(name) { this.name = name; }
  async getFullList() {
    if (!server.online) throw new FakeResponseError(0);
    downloadCounts.set(this.name, downloadCount(this.name) + 1);
    return [...rowsOf(this.name).values()].map((r) => ({ ...r }));
  }
  async update(id, body) {
    if (!server.online) throw new FakeResponseError(0);
    const row = rowsOf(this.name).get(id);
    if (!row) throw new FakeResponseError(404);
    // Mirrors the Update API rule: @request.body.owner:isset = false.
    if ('owner' in body) throw new FakeResponseError(400);
    rowsOf(this.name).set(id, { ...row, ...body });
    return { ...rowsOf(this.name).get(id) };
  }
  async create(body) {
    if (!server.online) throw new FakeResponseError(0);
    // Mirrors the Create API rule: owner must equal the authenticated user.
    if (!body.owner) throw new FakeResponseError(403);
    rowsOf(this.name).set(body.id, { ...body });
    return { ...body };
  }
  async delete(id) {
    if (!server.online) throw new FakeResponseError(0);
    if (!rowsOf(this.name).has(id)) throw new FakeResponseError(404);
    rowsOf(this.name).delete(id);
  }
  async authWithPassword(email) {
    return { token: 'token', record: { id: 'user-1', email, name: 'Family' } };
  }
  async authRefresh() {
    if (!server.online) throw new FakeResponseError(0);
    return { token: 'token', record: authState.model };
  }
}

globalThis.PocketBase = class {
  constructor() {
    this._realtime = {
      get isConnected() { return realtimeState.connected; },
      async subscribe(topic, listener) {
        if (!server.online) throw new FakeResponseError(0);
        realtimeState.subs.push(topic);
        if (!realtimeState.listeners.has(topic)) realtimeState.listeners.set(topic, []);
        realtimeState.listeners.get(topic).push(listener);
        realtimeState.connected = true;
        return async () => {};
      },
      async unsubscribe() {
        realtimeState.subs.length = 0;
        realtimeState.listeners.clear();
        realtimeState.connected = false;
      },
      async connect() { realtimeState.connected = true; },
    };
  }
  get realtime() { return this._realtime; }
  collection(name) { return new FakeCollection(name); }
  get authStore() {
    return {
      get token() { return authState.token; },
      model: authState.model,
      get isValid() { return !!authState.token; },
      clear() { authState.token = ''; authState.model = null; },
    };
  }
};

/* ---------------------------------- test ---------------------------------- */
// Plant a local-only record from an older build to prove that a logged-out
// device keeps stray records locally but never uploads them on login.
localStorage.setItem('listandgo:v2:schema', '3');
localStorage.setItem(
  'listandgo:v2:items',
  JSON.stringify([
    {
      id: 'local-ghost', owner: '', name: 'Ghost Item', categoryId: '',
      unit: 'stuks', defaultQty: 1, isEssential: false, isMultiUse: false,
    },
  ]),
);

const store = await import(new URL('../js/store.js', import.meta.url).href);
const step = (title) => console.log(`\n- ${title}`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const serverRowCount = () => [...server.collections.values()].reduce((sum, rows) => sum + rows.size, 0);

step('logged-out boot: no seeding, no server calls, planted cache stays local');
await store.initStore();
assert.equal(server.collections.size, 0, 'boot must not call PocketBase');
assert.equal((await store.getAllCategories()).length, 0, 'no default categories seeded');
assert.equal((await store.getAllRecipeCategories()).length, 0, 'no default recipe categories seeded');
assert.equal((await store.getAllRecipes()).length, 0, 'no default recipes seeded');
const plantedItems = await store.getAllItems();
assert.equal(plantedItems.length, 1, 'only the planted cached item is in memory');
assert.equal(plantedItems[0].id, 'local-ghost', 'planted record is readable');

step('logged-out mutators reject and never touch the server');
await assert.rejects(() => store.getOrCreateActiveList(), /Not logged in/);
await assert.rejects(() => store.addCategory('Produce', '#2D6A4F'), /Not logged in/);
await assert.rejects(() => store.addRecipeCategory('Dinner'), /Not logged in/);
await assert.rejects(() => store.addItem({
  name: 'Milk', categoryId: '', unit: 'liter', defaultQty: 1, isEssential: false, isMultiUse: false,
}), /Not logged in/);
await assert.rejects(() => store.addRecipe({ title: 'Soup' }), /Not logged in/);
await assert.rejects(() => store.resetAllData(), /Not logged in/);
await assert.rejects(() => store.restoreFromDexieBackup(), /Not logged in/);
assert.equal(server.collections.size, 0, 'rejected writes never reached PocketBase');
assert.equal((await store.getAllItems()).length, 1, 'local cache unchanged after rejected writes');

step('login: empty account stays empty, planted local records are not uploaded');
authState.token = 'token';
authState.model = { id: 'user-1', email: 'family@example.com', name: 'Family' };
await store.startSync();

assert.ok(realtimeState.subs.includes('PB_CONNECT'), 'PB_CONNECT subscribed');
assert.ok(realtimeState.subs.includes('grocery_items/*'), 'collection topic subscribed');
assert.equal(serverRowCount(), 0, 'nothing from the local cache was uploaded');
assert.equal((await store.getAllItems()).length, 0, 'server-empty collection replaced the planted cache');
assert.equal((await store.getAllCategories()).length, 0, 'new account has no categories');
assert.equal((await store.getAllRecipes()).length, 0, 'new account has no recipes');
assert.equal((await store.getAllMealPlans()).length, 0, 'new account has no meal plan');
assert.equal(store.getSyncStatus(), 'synced');

step('logged-in creates sync to the server with owner = user-1');
const categoryId = await store.addCategory('Produce', '#2D6A4F');
const itemId = await store.addItem({
  name: 'Milk', categoryId, unit: 'liter', defaultQty: 1, isEssential: false, isMultiUse: false,
});
const list = await store.getOrCreateActiveList();
const lineId = await store.addGroceryItem(list.id, itemId, 'Milk', categoryId, 1, 'liter');
assert.equal(rowsOf('categories').get(categoryId)?.owner, 'user-1', 'category synced with owner');
assert.equal(rowsOf('items_library').get(itemId)?.owner, 'user-1', 'item synced with owner');
assert.equal(rowsOf('grocery_lists').get(list.id)?.owner, 'user-1', 'list synced with owner');
const uploadedLine = rowsOf('grocery_items').get(lineId);
assert.ok(uploadedLine, 'grocery line synced to the server');
assert.equal(uploadedLine.owner, 'user-1', 'uploaded line carries the user id');

step('offline check-off is kept locally and queued');
server.online = false;
deviceOnline = false;
await store.toggleChecked(lineId, true);

const queued = JSON.parse(localStorage.getItem('listandgo:v2:check-queue') ?? '{}');
assert.equal(queued[lineId]?.isChecked, true, 'check-off queued with its state');
assert.ok(queued[lineId]?.at, 'check-off queued with its timestamp');
const queuedAt = queued[lineId].at;
assert.equal(store.getSyncStatus(), 'offline', 'status flips to offline while disconnected');
const localOffline = (await store.getGroceryItems(list.id)).find((i) => i.id === lineId);
assert.equal(localOffline.isChecked, true, 'line checked locally while offline');
assert.equal(rowsOf('grocery_items').get(lineId).isChecked, false, 'server still unchecked');

step('coming back online: download, overlay and queue flush agree');
deviceOnline = true;
server.online = true;
window.dispatchEvent(new Event('online'));
await wait(80);

const serverLine = rowsOf('grocery_items').get(lineId);
assert.equal(serverLine.isChecked, true, 'server received the queued check-off');
assert.equal(serverLine.checkChangeAt, queuedAt, 'server received the tap timestamp');
assert.equal(localStorage.getItem('listandgo:v2:check-queue'), null, 'queue drained');
assert.equal(store.getSyncStatus(), 'synced');
const localOnline = (await store.getGroceryItems(list.id)).find((i) => i.id === lineId);
assert.equal(localOnline.isChecked, true, 'local line stays checked after refresh');
assert.equal(localOnline.checkChangeAt, queuedAt, 'local timestamp survives the refresh');

step('a rejected write is rolled back and announces sync-failed');
server.online = false;
deviceOnline = true; // browser thinks it is online: status should become 'error'
document.events.length = 0;
const qtyBefore = localOnline.qty;
await assert.rejects(() => store.updateQty(lineId, '9 kg'), /HTTP 0/);
const rolledBack = (await store.getGroceryItems(list.id)).find((i) => i.id === lineId);
assert.equal(rolledBack.qty, qtyBefore, 'quantity rolled back to the previous text');
assert.ok(document.events.some((e) => e.type === 'sync-failed'), 'sync-failed dispatched');

step('realtime events coalesce into one re-download of that collection');
server.online = true;
deviceOnline = true;
rowsOf('grocery_items').set('remote-line', {
  id: 'remote-line', owner: 'user-1', listId: list.id, itemId: 'item-9', name: 'Bread',
  categoryId: 'cat-1', qty: '1 loaf', isChecked: false, checkChangeAt: '', sourceRecipeIds: '[]',
});
const downloadsBefore = downloadCount('grocery_items');
const groceryListeners = realtimeState.listeners.get('grocery_items/*') ?? [];
assert.equal(groceryListeners.length, 1, 'exactly one listener per collection topic');
for (let n = 0; n < 3; n++) for (const listener of groceryListeners) listener({ action: 'create' });
await wait(350);
assert.equal(downloadCount('grocery_items') - downloadsBefore, 1, 'three events caused one download');
assert.ok((await store.getGroceryItems(list.id)).some((i) => i.id === 'remote-line'),
  'line created on another device arrived through realtime');

step('re-subscribing never stacks duplicate realtime listeners');
assert.equal(realtimeState.subs.length, 9, 'PB_CONNECT + 8 collections, once each');
await store.startSync();
window.dispatchEvent(new Event('online'));
await wait(50);
assert.equal(realtimeState.subs.length, 9, 'still one subscription per topic');
assert.equal((realtimeState.listeners.get('grocery_items/*') ?? []).length, 1, 'no stacked listener');

step('download replaces local state when the server list no longer has a line');
server.online = true;
rowsOf('grocery_items').delete(lineId);
await store.startSync();
assert.equal((await store.getGroceryItems(list.id)).some((i) => i.id === lineId), false,
  'line removed locally after the server list replaced it');

step('logout clears local data, closes realtime and blocks writes again');
localStorage.setItem('listandgo:v2:check-queue', JSON.stringify({ x: { isChecked: true, at: 'now' } }));
store.logout();
assert.equal(localStorage.getItem('listandgo:v2:check-queue'), null, 'queue cleared on logout');
assert.equal(realtimeState.connected, false, 'realtime disconnected on logout');
assert.equal(store.getSyncStatus(), 'offline');
assert.equal((await store.getAllCategories()).length, 0, 'memory cleared on logout');
assert.equal((await store.getAllItems()).length, 0, 'items cleared on logout');
await assert.rejects(() => store.getOrCreateActiveList(), /Not logged in/, 'writes rejected after logout');

console.log('\nAll sync smoke checks passed.');
/* eslint-enable jsdoc/require-jsdoc -- end of the test stub section */
