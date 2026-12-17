# Manual PocketBase Setup Guide for List&GO

This guide walks you through creating the PocketBase backend **manually** via the Admin UI (`/_/`).

It matches the V2 data layer described in `docs/V2 - PB changes.md` and implemented in `js/store.js`, where every synced record is `{ id, owner }` plus collection-specific fields.

---

## 0. What changed from the old workspace setup

| Old guide (workspace model) | V2 (current) |
|---|---|
| 12 collections incl. `workspaces`, `units`, `workspace_members` | 8 collections — see §2 |
| Records owned via `workspaceId` | Records owned via `owner` (= PocketBase user id) |
| `localId`, `isSynced`, `isDeleted`, `updatedAt` on every record | None of these — records use `id` (UUID) and are hard-deleted |
| Rules: `workspaceId = @request.auth.workspaceId` | Rules: `owner = @request.auth.id` (§3.3) |
| `users.workspaceId` custom field | No custom field on `users`; one shared family account (§5) |
| `units` collection | Units are free text (`unit` on items/ingredients). A grocery line has no unit column — its quantity is display text |
| `store_layouts` collection | Removed — there are no named store layouts. Category order lives on `categories.sortOrder` |
| `meal_plans.date` | Removed — the meal plan is an unscheduled queue of recipes |

If your server already has the old collections, open **Collections** in the Dashboard and delete `workspaces`, `units`, `workspace_members`, any `families`, and `store_layouts`. Then edit **users** and remove the `workspaceId` field if it exists. For an existing V2 server, follow §9 instead of recreating everything.

---

## 1. Prerequisites

- A running PocketBase server (for this project: `http://141.148.233.82:8090`)
- A superuser account, created on first run at `http://<host>:8090/_/`
- Log in to the Dashboard (`/_/`) with that account

Quick check that the server is up:

```bash
curl -s http://<host>:8090/api/health
# {"message":"API is healthy.","code":200,"data":{}}
```

---

## 2. The 8 collections the app expects

Create them in this order. The links between records are plain text ids, so the order is only for your own sanity — the single exception is `owner`, which is a Relation to the built-in `users` collection:

| # | Collection | Purpose | Fields (excl. `id`) |
|---|---|---|---|
| 1 | `categories` | Store aisles / product groups | 4 |
| 2 | `recipe_categories` | Meal-type labels (Pasta, Salad, …) | 2 |
| 3 | `items_library` | Master product / ingredient catalogue | 7 |
| 4 | `recipes` | Recipe metadata | 9 |
| 5 | `recipe_ingredients` | Recipe → item lines with quantity | 5 |
| 6 | `grocery_lists` | Named shopping lists | 5 |
| 7 | `grocery_items` | Shopping list lines | 9 |
| 8 | `meal_plans` | A recipe queued for cooking | 4 |

Conventions used by `js/store.js`:

- **`id`** — a UUID v4 generated client-side with `crypto.randomUUID()` (36 characters incl. hyphens). PocketBase's default `id` field is 15 characters, so it must be resized (§3.2).
- **`owner`** — the PocketBase user id of the logged-in account, stored as a single **Relation** to the built-in `users` collection (Max select 1, required, cascade delete off — see §4). On the wire it is still the plain user id string (`"USER_ID"`, or `""` when unset), so the app reads it exactly as it did when the field was Text. It is `''` only for records created while logged out; those are local-only.
- **No `updatedAt` field.** The app no longer writes a last-change timestamp. PocketBase's own `updated` system field records server-side change time and is ignored by the app. Where a timestamp matters for UX it is a dedicated field (`recipes.usedAt`, `grocery_items.checkChangeAt`, `grocery_lists.createdAt`).
- **References are plain Text ids, not Relations** — the only exception is `owner` (Relation → `users`, §4). The app joins, sorts and cascades in memory, and sometimes writes placeholder ids such as `uncategorized`. Do not convert `categoryId`, `recipeCategoryId`, `itemId`, `listId` or `recipeId` to relation fields.
- **`sourceRecipeIds` is JSON stored in a Text field** (e.g. `["uuid"]`), not a PocketBase JSON field — the app runs `JSON.parse()` on the returned string.

> Sync is wired up: `js/store.js` mirrors all eight collections to PocketBase (download on login/reconnect/foreground, optimistic writes with rollback, realtime subscriptions, offline check-off queue). See §10 for the exact behaviour, what the app reads and writes, and how to verify it.

---

## 3. Steps that are the same for every collection

### 3.1 Create the collection

1. **Collections** → **New collection**
2. Enter the collection name exactly as listed in §4
3. Choose **Base** (not View/Auth)
4. Build the fields from §4 (do **not** add `created`, `updated`, `collectionId` or `collectionName` — PocketBase adds those system fields itself)

### 3.2 Resize the `id` field first

Every collection has a system `id` field. Edit it and change:

- **Max length** (max size): `64` — the app sends 36-character UUIDs
- **Pattern**: `^[a-z0-9-]+$` — hyphens must be allowed

Leave the autogenerate pattern at its default; the app always sends its own `id`, so the server never needs to generate one. If you skip this step, creating records from the app fails with an `id` validation error (400).

### 3.3 API rules (all 8 collections use the same set)

| Rule | Value |
|---|---|
| List | `owner = @request.auth.id` |
| View | `owner = @request.auth.id` |
| Create | `@request.auth.id != "" && @request.body.owner = @request.auth.id` |
| Update | `owner = @request.auth.id && @request.body.owner:isset = false` |
| Delete | `owner = @request.auth.id` |

- Every family device logs in with the same shared family account, so `owner` equals that user's id and all devices see the same records.
- The update rule blocks changing `owner`, so a record can never move to another account.
- In the Dashboard an **empty** rule means public access and a **locked** rule means superuser-only — do not use either here.
- This is PocketBase's documented single-relation ownership pattern: with `owner` as a single Relation to `users` the field resolves to the related id string, so the four rules above work unchanged.
- Because `owner` is a Relation, PocketBase validates on save that the id exists in `users` (§7). The app always sends the logged-in user's own id on create and never sends `owner` on update, so both cases pass.

---

## 4. Collection schemas

Rules for every collection in this section: the standard set from §3.3.

**`owner` is the only Relation field in the schema.** In all eight collections it points to the built-in `users` collection:

| Option | Value |
|---|---|
| Collection | `users` |
| Max select | `1` — a multi-relation returns an array, which the app does not expect (§7) |
| Required | yes |
| Cascade delete | **off** — deleting the family user must not wipe the family's data (§5) |

On the wire the field is still the plain user id string (`"USER_ID"`, or `""` when unset), so the app reads it exactly as it did when the field was Text. PocketBase additionally validates on save that the id exists in `users` (§7).

Every other reference column (`categoryId`, `recipeCategoryId`, `itemId`, `listId`, `recipeId`) stays **Text** — see §2.

**Indexes:** the SQL below lists the indexes the app's queries benefit from, including one on `owner`. Check the collection's **Indexes** tab first: if an index covering `owner` is already listed there (PocketBase may add one with the relation field), skip the `idx_*_owner` statement — the query only needs one index on `owner`.

### 4.1 `categories`

Store aisles / product groups. The first app run seeds 11 defaults when the collection is empty.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `name` | Text | yes | Max 255 | e.g. `Groenten & Fruit` |
| `color` | Text | no | Max 15 | Hex colour, e.g. `#2D6A4F` |
| `sortOrder` | Number | no | Min 0, integer | Position on the store walk; lists sort by this, then by name |

**Indexes:**

```sql
CREATE INDEX `idx_categories_owner` ON `categories` (`owner`)
```

### 4.2 `recipe_categories`

Meal-type labels (Pasta, Salad, Soup, …). The first app run seeds 12 defaults when the collection is empty.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `name` | Text | yes | Max 255 | Display name |

**Indexes:**

```sql
CREATE INDEX `idx_recipe_categories_owner` ON `recipe_categories` (`owner`)
```

### 4.3 `items_library`

Master catalogue of products and ingredients. The first app run seeds a default catalogue when the collection is empty.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `name` | Text | yes | Max 255 | Display name |
| `categoryId` | Text | no | Max 64 | Category UUID (may also be `''` or `uncategorized`) |
| `unit` | Text | no | Max 64 | **Free text** unit, e.g. `stuks`, `kg`, `gram`, `liter` — not a foreign key (renamed from `unitId`) |
| `defaultQty` | Number | no | Min 0 | Default quantity, fallback `1` |
| `isEssential` | Bool | no | — | Appears in the Essentials quick-add list |
| `isMultiUse` | Bool | no | — | `true` = staple (pepper), `false` = one-time buy (milk) |

**Indexes:**

```sql
CREATE INDEX `idx_items_library_owner` ON `items_library` (`owner`)
CREATE INDEX `idx_items_library_category` ON `items_library` (`categoryId`)
```

### 4.4 `recipes`

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `title` | Text | yes | Max 255 | Recipe title |
| `recipeCategoryId` | Text | no | Max 64 | Recipe category UUID; the app falls back to `uncategorized` |
| `prepTime` | Number | no | Min 0 | Minutes |
| `servingsBase` | Number | no | Min 0 | Base portions, default `4` |
| `instructionsUrl` | Text | no | Max 500 | **Text, not URL** — the app writes `''` when there is no link |
| `notes` | Text | no | Max 5000 | Free-text notes |
| `isFavourite` | Bool | no | — | Optional favourite flag |
| `usedAt` | Text | no | Max 32 | ISO timestamp of the last "Add to Plan"; `''` when never planned. Drives the **Recent** filter |

**Indexes:**

```sql
CREATE INDEX `idx_recipes_owner` ON `recipes` (`owner`)
CREATE INDEX `idx_recipes_title` ON `recipes` (`title`)
```

### 4.5 `recipe_ingredients`

Recipe → item lines. Quantity is per `servingsBase` persons.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `recipeId` | Text | yes | Max 64 | FK to `recipes.id` |
| `itemId` | Text | yes | Max 64 | FK to `items_library.id` |
| `quantity` | Number | no | Min 0 | Per base servings, fallback `1` |
| `unit` | Text | no | Max 64 | Free-text unit, fallback `pcs` (renamed from `unitId`) |

**Indexes:**

```sql
CREATE INDEX `idx_recipe_ingredients_owner` ON `recipe_ingredients` (`owner`)
CREATE INDEX `idx_recipe_ingredients_recipe` ON `recipe_ingredients` (`recipeId`)
CREATE INDEX `idx_recipe_ingredients_item` ON `recipe_ingredients` (`itemId`)
```

> Cascades are handled in the app (`deleteItem` removes the item's ingredient lines, `deleteRecipe` removes the recipe's lines), so the reference columns (`recipeId`, `itemId`) stay plain Text with no relation/cascade options — `owner` is the only Relation on this collection (§4).

### 4.6 `grocery_lists`

Named shopping lists. Only one list is active at a time; archiving sets `isActive = false` and `isArchived = true`.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `name` | Text | yes | Max 255 | e.g. `Weekly Shop` |
| `isActive` | Bool | no | — | The list the quick-add actions write to |
| `isArchived` | Bool | no | — | Past, read-only lists stay on the server |
| `createdAt` | Text | no | Max 32 | ISO timestamp — custom field, **not** PocketBase's `created` |

**Indexes:**

```sql
CREATE INDEX `idx_grocery_lists_owner` ON `grocery_lists` (`owner`)
```

### 4.7 `grocery_items`

Shopping list lines. Name and category are denormalised so the list renders offline without lookups.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `listId` | Text | yes | Max 64 | FK to `grocery_lists.id` |
| `itemId` | Text | yes | Max 64 | FK to `items_library.id` |
| `name` | Text | no | Max 255 | Denormalised display name |
| `categoryId` | Text | no | Max 64 | Denormalised category for store sorting |
| `qty` | Text | no | Max 500 | **Display text, not a number** — every contribution is appended, e.g. `300 gram + 1 tablespoon + 0.1 kg` |
| `isChecked` | Bool | no | — | In-cart state |
| `checkChangeAt` | Text | no | Max 32 | ISO timestamp of the last check/uncheck; `''` when never toggled. Orders the COMPLETED section (most recent first) |
| `sourceRecipeIds` | Text | no | Max 2000 | **JSON array string** of recipe ids, e.g. `["uuid"]` — not a JSON field |

There is no `unit` column on this collection: the unit is part of the `qty` display text.

**Indexes:**

```sql
CREATE UNIQUE INDEX `idx_grocery_items_list_item` ON `grocery_items` (`listId`, `itemId`)
CREATE INDEX `idx_grocery_items_owner` ON `grocery_items` (`owner`)
```

> The V2 notes call for a unique index on `(owner, item)`. It is scoped per list here (`listId`, `itemId`) because `addGroceryItem()` merges lines by list + item, and archived lists keep their lines — a family-wide unique index would block adding an item to a new list after archiving.

### 4.8 `meal_plans`

One record per planned recipe. A recipe can be planned more than once, and the plan has no dates — it is a queue of recipes to cook, in the order they were added.

| Name | Type | Required | Options | Notes |
|---|---|---|---|---|
| `owner` | Relation → `users` | yes | Max select 1, cascade delete off | PocketBase user id |
| `recipeId` | Text | yes | Max 64 | FK to `recipes.id` |
| `servingsTarget` | Number | no | Min 0 | Overrides `servingsBase`, fallback `4` |
| `isCooked` | Bool | no | — | Cooked meals stay visible, greyed out |

**Indexes:**

```sql
CREATE INDEX `idx_meal_plans_owner` ON `meal_plans` (`owner`)
CREATE INDEX `idx_meal_plans_recipe` ON `meal_plans` (`recipeId`)
```

---

## 5. The built-in `users` auth collection

The app authenticates through `pb.collection('users').authWithPassword(email, password)` and registers with `pb.collection('users').create({ email, password, passwordConfirm: password, name })` — see `js/pocketbase.js`.

1. Open **Collections → users**.
2. Confirm it has an optional Text field **`name`** (Max 255). `js/store.js` maps `name` to the display name and falls back to the email prefix when it is empty; add the field if it is missing.
3. Keep **Identity/Password** authentication enabled (default).
4. Do **not** add a `workspaceId` field — that belonged to the old model.
5. Choose how the shared family account is created:

   **Option A — create it in the Dashboard (recommended)**
   - **Lock** the **Create rule** (superuser only) so strangers cannot register.
   - Open **users → New record** and fill in `email`, `password`, `name`.
   - Everyone in the family logs in with these credentials. Since all 8 collections scope by `owner = @request.auth.id`, every device sees the same records.

   **Option B — let the app create the account**
   - Leave the **Create rule** as an empty string (public) so the **Create account** sheet in the app works, then log in with the new account.
   - Lock the Create rule again once the family account exists — signup is then closed again.

> **Keep Cascade delete OFF on every collection's `owner` relation (§4).** With `owner` pointing at `users`, cascade delete would make deleting the family user record wipe all 8 collections.
>
> **A recreated account gets a new id.** `owner` stores the user id. If the family user is deleted and created again, existing records still point at the old id: the API rules no longer match them, so the app downloads an empty list and replaces its cache. Backfill `owner` with the new id before any device syncs (§9).

---

## 6. Verify the setup

### 6.1 Dashboard checklist

- Collections list shows the 8 base collections from §2 plus `users`; the old `workspaces`, `units`, `workspace_members` and `store_layouts` are gone.
- Each base collection: `id` has Max length 64 with hyphens allowed in the pattern; the fields match §4; the API rules match §3.3; the indexes listed are present.
- Every base collection's `owner` is a **Relation** to `users` with Collection = `users`, Max select `1`, Required = yes and Cascade delete = **off**.
- No collection has an `updatedAt` field, and `meal_plans` has no `date` field.
- `items_library` and `recipe_ingredients` have a `unit` field (not `unitId`).
- `grocery_items` has `qty` as **Text**, a `checkChangeAt` Text field, no `unit` field, and the unique index on (`listId`, `itemId`).
- `recipes` has a `usedAt` Text field.
- `users` has the `name` Text field and no `workspaceId` field.

### 6.2 API smoke test

Replace `<host>`, the login credentials and `<USER_ID>` with your values.

```bash
HOST=http://<host>:8090

# 1. Log in as the shared family account → returns { "token": "...", "record": { "id": "<USER_ID>", ... } }
curl -s -X POST "$HOST/api/collections/users/auth-with-password" \
  -H 'Content-Type: application/json' \
  -d '{"identity":"family@example.com","password":"your-password"}'

TOKEN="<token from step 1>"
USER_ID="<record.id from step 1>"

# 2. Every collection must answer 200 — a 404 means the collection does not exist
for c in categories recipe_categories items_library recipes recipe_ingredients \
         grocery_lists grocery_items meal_plans; do
  printf '%-20s -> ' "$c"
  curl -s -o /dev/null -w '%{http_code}\n' \
    "$HOST/api/collections/$c/records?perPage=1" -H "Authorization: $TOKEN"
done

# 3. Create a record with a client-generated UUID id (fails with 400 if §3.2 was skipped)
curl -s -X POST "$HOST/api/collections/grocery_lists/records" \
  -H "Authorization: $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"id\":\"11111111-1111-4111-8111-111111111111\",\"owner\":\"$USER_ID\",\"name\":\"Setup test\",\"isActive\":false,\"isArchived\":false,\"createdAt\":\"2026-01-01T00:00:00.000Z\"}"

# 4. Clean up the test record
curl -s -X DELETE "$HOST/api/collections/grocery_lists/records/11111111-1111-4111-8111-111111111111" \
  -H "Authorization: $TOKEN"
```

Expected: step 2 prints `200` for all eight collections; step 3 returns the created record with the UUID `id`; step 4 returns `204`.

A logged-in app performs the same calls: it downloads each of the eight collections with `getFullList({ batch: 500 })`, patches records with `update()`, creates them with `create({ id, owner, ... })` and deletes them with `delete()`. If any of these report `403` or `400`, re-check §3.2, §3.3 and §4. Step 3's `owner` is the logged-in user's id, which is also the record the Relation validates against — a `400` mentioning `owner` means the relation target or the user id is wrong (§7).

---

## 7. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `404` with `"Missing collection context."` on `/api/collections/<name>/records` | Collection does not exist yet, or the name has a typo (names are case-sensitive). |
| `403` with `"Only superusers can perform this action."` on a records request | The collection's rule is locked (or still at the default). Paste the rules from §3.3. |
| `401` `"The request requires valid record authorization token."` on `/api/collections/<name>` (no `/records`) | That is the collection **metadata** endpoint; only superusers may call it. Use the `/records` endpoint for checks. |
| `400` validation error on `id`: `must be at most 15 characters` or pattern mismatch | §3.2 not applied — raise the `id` field's max length to 64 and allow `-` in the pattern. |
| `403` on create while logged in | `owner` in the body is empty or differs from the authenticated user id. `getOwner()` returns `''` when the app is not logged in, which fails the create rule. |
| `400` "Invalid field options" when saving a collection | Re-check the field type options in the Dashboard: Text fields need a max length, Number fields need a min (0), and unspecified options can stay at their defaults. |
| `400` validation error on `grocery_items.qty` or `checkChangeAt` | These are **Text** fields (max 500 / max 32). A Number or Date field rejects the app's strings. |
| Stale fields still visible in the Dashboard (`updatedAt`, `unitId`, `meal_plans.date`) | Leftover from an older schema. The app no longer reads or writes them, so they stay empty; remove them per §9. |
| Recipe ingredients show "Unknown Item" or recipe links vanish after sync | `sourceRecipeIds` was created as a **JSON** field, or `categoryId` / `recipeCategoryId` / `unit` as relations. The app expects Text with `JSON.parse()`-able strings. |
| Deleting an item or recipe leaves rows behind on the server | Expected: cascades are done in the app, not on the server. Do not add relation fields for this. |
| Items grouped under "Other" after deleting a category | Expected: the app keeps `categoryId` and falls back to the neutral "Other" group and colour. |
| `400` `validation_missing_rel_records` "Failed to find all relation records with the provided ids" | `owner` points at a user id that no longer exists (family user deleted and recreated) or the Relation's target collection is not `users`. Backfill the current user id (§9). |
| `400` `validation_required` on `owner` | A create was sent without an owner. The app only sends `owner` while logged in — log in again and retry. |
| The app shows an empty list after converting `owner` to a Relation | Deleting and recreating the field left existing rows with an empty `owner`, so `owner = @request.auth.id` hides them. Backfill `owner` (§9) **before** opening the app on any device — a download replaces the cached list. |
| `owner` comes back as an array (`["USER_ID"]`) in API responses | The field's Max select is `2` or more. Set it to `1`: the app expects a single relation (a plain id string) and otherwise treats `owner` as empty. |

---

## 8. Collection summary (quick reference)

Field counts exclude the `id` field and PocketBase's system fields (`collectionId`, `collectionName`, `created`, `updated`). Every collection uses the rules from §3.3 and needs `id` resized per §3.2.

| # | Collection | Fields | Indexes | Notes |
|---|---|---|---|---|
| 1 | `categories` | 4 | `owner` | `color`, `sortOrder`; 11 seeded defaults |
| 2 | `recipe_categories` | 2 | `owner` | name only; 12 seeded defaults |
| 3 | `items_library` | 7 | `owner`, `categoryId` | `unit` free text; `isEssential`, `isMultiUse` |
| 4 | `recipes` | 9 | `owner`, `title` | `instructionsUrl` + `notes` Text; `isFavourite`, `usedAt` |
| 5 | `recipe_ingredients` | 5 | `owner`, `recipeId`, `itemId` | quantity per `servingsBase`; `unit` free text |
| 6 | `grocery_lists` | 5 | `owner` | `isActive`, `isArchived`, custom `createdAt` |
| 7 | `grocery_items` | 9 | unique `(listId, itemId)`, `owner` | `qty` display Text; `checkChangeAt`; `sourceRecipeIds` JSON string in Text |
| 8 | `meal_plans` | 4 | `owner`, `recipeId` | unscheduled queue — no `date` |

---

## 9. Migrating an existing PocketBase instance

Only needed when a server was already built from an older version of this guide. A fresh server just follows §4. Applied in place it keeps the existing records; recreating the collections is only safe while they are still empty.

| Collection | Action |
|---|---|
| all 8 collections | Change `owner` from Text to a single **Relation** → `users` (Max select 1, required, cascade delete off) — see the notes below |
| `store_layouts` | **Delete the collection** — store layouts were removed; category order lives on `categories.sortOrder` |
| `categories`, `recipe_categories` | Remove the `updatedAt` field |
| `items_library` | Rename `unitId` → `unit` (type stays Text); remove `updatedAt` |
| `recipes` | Add `usedAt` (Text, Max 32, not required); remove `updatedAt` |
| `recipe_ingredients` | Rename `unitId` → `unit`; remove `updatedAt` |
| `grocery_lists` | Remove `updatedAt` (keep `createdAt`) |
| `grocery_items` | Change `qty` from Number to **Text** (Max 500); remove `unit`; add `checkChangeAt` (Text, Max 32); remove `updatedAt` |
| `meal_plans` | Remove `date` and `updatedAt`; drop the `idx_meal_plans_date` index |

Notes:

- Existing `grocery_items` rows keep their numeric value after `qty` becomes Text, so a row that used to be `qty = 300, unit = "gram"` reads `300` until the next contribution is appended by the app (`300 + 1 tbsp`). Edit the text by hand if you want `300 gram` straight away.
- Existing `meal_plans` rows simply become part of the unscheduled queue; nothing is lost by dropping `date`.
- Clients that still have the previous app version cached in localStorage migrate their own records once on next boot (see `migrateCachedCollections()` in `js/store.js`), so no server-side data rewrite is required.
- **`owner` (all eight collections) is a Relation to `users`.** PocketBase cannot change an existing field's type, so the field is deleted and recreated as a Relation. Recreating it leaves every existing row with an empty `owner`, and rows without an owner are invisible under `owner = @request.auth.id`, so the next app download would replace the device cache with an empty list. Backfill before any device syncs again: keep the apps closed, stop PocketBase and run `UPDATE <collection> SET owner = '<USER_ID>';` on `pb_data/data.db` for each of the 8 tables — or, with PocketBase running, PATCH each record as a superuser via `/api/collections/<collection>/records/<id>` with `{"owner": "<USER_ID>"}`. The records then reappear for the shared account.
- Keep **Cascade delete off** on `owner`, otherwise deleting the family `users` record deletes every record in all 8 collections.
- The API rules (§3.3) do not change, and the app needs no change: a single relation is still returned as the plain user id string.

---

## 10. How the app syncs with these collections

Implemented in `js/store.js` (single data layer: in-memory `Map`s mirrored to localStorage). All eight collections are mirrored; the server list is the truth, there is no per-record merge and no `updatedAt`/`isSynced` field.

### 10.1 When sync runs

| Trigger | What happens |
|---|---|
| Boot with a stored token (`tryAutoRefresh()`) | `startSync()` → subscribe realtime → download all 8 collections |
| Login / create account | Same as boot |
| Device comes back online (`online` event) | `resumeSync()`: renew subscriptions, re-download everything, flush the check queue |
| App returns to the foreground (`visibilitychange`) | Same as coming online |
| Realtime reconnect (`PB_CONNECT`) | Same — catches up on whatever happened while the socket was down |
| Realtime record event (`<collection>/*`) | A debounced (200 ms) re-download of that one collection |
| Logout / reset (`stopSync()`) | Timers cleared, check queue dropped, realtime unsubscribed |

### 10.2 Downloads

- `getFullList({ batch: 500, requestKey: null })` per collection, in dependency order (`categories` → `recipe_categories` → `items_library` → `recipes` → `recipe_ingredients` → `grocery_lists` → `meal_plans` → `grocery_items`).
- The downloaded records **replace** the local collection. Only the fields listed in §4 are kept; PocketBase system fields (`collectionId`, `created`, `updated`, …) are dropped.
- A failed or cancelled download (`requestKey: null` disables the SDK's auto-cancellation) leaves the cached data untouched, so the grocery list keeps working offline.
- **First login on an empty server:** local records whose `owner` is `''` (seeded or created while logged out) are uploaded with the logged-in user's id before any replace, so a guest-built catalogue becomes the family's starting point. That id belongs to the authenticated `users` record, which is exactly what the `owner` Relation validates against.

### 10.3 Writes

- Every mutation writes locally first (instant UI), then mirrors to PocketBase: `update(id, body)` — falling back to `create({ id, owner, ...body })` when the patch answers `404` (record created offline, restored by undo, or seeded before the first login) — or `delete(id)` (a `404` counts as success).
- The body is rebuilt from the declared field list, so it never contains `owner` and always satisfies the Update rule (`@request.body.owner:isset = false`). The create fallback sends `owner` = the logged-in user id — the id must exist in `users`, otherwise PocketBase rejects the save with `400 validation_missing_rel_records`.
- Writes send `{ requestKey: null }`, so two quick edits on the same record are never auto-cancelled by the SDK.
- **Failure = rollback:** if the server refuses the write (or the device is offline) the previous record is put back, the UI re-renders, and the `sync-failed` snackbar shows "Not saved". No write is retried in the background — only check-offs are queued (see 10.4).

### 10.4 Offline check-offs (the only offline write queue)

- `toggleChecked(id, isChecked)` updates the line and its `checkChangeAt` locally, then queues `{ isChecked, at }` under the localStorage key `listandgo:v2:check-queue` and tries to flush.
- After every download the queue is re-applied on top of the server lines (`overlayQueuedChecks()`), so a tap is never undone by a refresh that raced it.
- `flushCheckQueue()` sends one line at a time with `{ isChecked, checkChangeAt }`; an entry is removed only if it still holds the values that were sent (a newer tap survives). A `404` drops the entry (line deleted elsewhere); any other error stops the flush and keeps the rest for the next trigger.
- `logout()` / `stopSync()` clears the queue so a previous family's taps are never written into the next session.

### 10.5 Realtime

- Subscribes to `PB_CONNECT` plus `<collection>/*` for each of the eight collections; listeners are cached per collection so a reconnect can never stack duplicates, and the SDK keeps them across reconnects.
- The UI never talks to PocketBase directly: components call the store and re-render on the store's change events.

### 10.6 Settings → Data & Sync

- Shows the live status from `getSyncStatus()`: `offline` (no session / no network), `syncing`, `synced`, `error`.
- **Reset to defaults is local-only.** It stops sync, wipes this device's cache and re-seeds defaults (`categories`, `recipe_categories`, `items_library`), then restarts sync — the family's records come back from the server on the next download, and the fresh defaults are only uploaded if the server collection is empty. It does **not** delete server data.
- Changing or deleting categories is mirrored normally; the reorder of categories in the store layout saves `sortOrder` on each category.

### 10.7 Quick manual check

1. Open the app logged out, add a category or item, then log in: the record should appear in the PocketBase Dashboard with your user id in `owner`.
2. Open the app on two devices (same family account): checking a line on one should move it on the other within a second or two.
3. On one device go offline (DevTools → Network → Offline), check a few lines, reload while still offline: the checks stick. Go back online and the server records show `isChecked = true` and a matching `checkChangeAt`.
4. While online, edit an item whose collection was not created correctly: the line snaps back and the snackbar says "Not saved".
