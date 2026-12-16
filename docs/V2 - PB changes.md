# Grocery app: add PocketBase sync

## Your task
Read the existing code, then propose an implementation plan. Don't write code yet.
Aim for the simplest solution that stays maintainable and feels instant. No framework, sync library or new build step.

## Current app
- Native HTML, CSS and JS. All data in IndexedDB, no backend.
- Screens:
  1. Items list
  2. Recipe list: search and select recipes for the weekly plan
  3. Weekly plan: add recipe ingredients to the grocery list
  4. Grocery list: ordered according to store
- Lists use search with autocomplete.
- Typical size: 1,000 items, 200 recipes, 25 lines per grocery list.

## Requirements
- A family shares all lists, and changes sync between devices.
- Checking off grocery items works offline. Everything else may require a connection.
- Authentication.
- No noticeable lag.

## Decisions

### Data layer
- One `store.js` is the only code that touches PocketBase or localStorage.
- Keep data in memory as `Map`s keyed by ID. Search, autocomplete, sorting and joins run in memory.
- Cache each collection in localStorage for instant start and offline use. IndexedDB is then only read for the one-time import, and left untouched.

### Sync
- No per-record merging. On any realtime event, re-download that collection with `getFullList()`, debounced by about 200 ms.
- Also refresh everything on startup, reconnect (`PB_CONNECT`), coming online and returning to the foreground.
- If subscribing fails while offline, subscribe again on those triggers.
- A failed or cancelled download keeps the current data.
- Quick taps (add or remove a grocery line): update the screen first, then send. Revert and show "Not saved" on failure.
- Forms (such as editing a recipe): await the save.

### Offline check-off (the only offline write)
- Queue in localStorage: `{lineId: checked}`. The UI shows the queued value over the server value.
- Flush on toggle, startup, coming online and foreground. One flush at a time, until the queue is empty.
- Don't flush if `pb.authStore.isValid` is false. The API rules would return 404 and the change would be lost.
- Send with `requestKey: null`.
- On success, update the cached line, then remove the entry only if its value didn't change while sending.
- On 404 the line was deleted, so drop the entry. On other errors keep it and retry later.

### Auth
- One shared email and password per family, using PocketBase's built-in auth.
- Being offline never blocks cached data. Refresh the token when online, and show login only if the server rejects it.
- On logout, clear the cache and queue.

### Data model (adapt fields to the existing code)

- Store related IDs only, join in memory and skip missing records.
- Cascade delete on `list.item` and `plan.recipe`. PocketBase does not enforce IDs inside the `ingredients` JSON.
- Unique index on `list (owner, item)`. Adding an item already listed updates its line.

API rules:

```
list/view/delete: owner = @request.auth.id
create:           @request.auth.id != "" && @request.body.owner = @request.auth.id
update:           owner = @request.auth.id && @request.body.owner:isset = false
```

### Offline app shell
A service worker caches HTML, JS, CSS and a self-hosted copy of the PocketBase SDK. It never caches `/api/`. Requires HTTPS.

## Suggested phases
1. Move all data access into `store.js`, with no change in behaviour.
2. PocketBase setup, API rules, login and import.
3. Download, cache, realtime and server writes.
4. Offline queue and service worker.


