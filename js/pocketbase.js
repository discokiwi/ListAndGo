// @ts-nocheck -- PocketBase types unavailable; loaded via global UMD vendor script
/* global PocketBase -- provided by <script> tag pointing to js/vendor/pocketbase.umd.js */
/**
 * PocketBase client wrapper for List&GO.
 * Business Logic: Provides a singleton PocketBase client instance and the auth
 * functions (login, createAccount, logout, isAuthenticated, autoRefresh).
 * The auth token is automatically persisted to localStorage by PB's built-in
 * authStore. Data sync is not here: `js/store.js` borrows this shared client
 * (via `getClient()`) for the collection and realtime calls, so every request
 * reuses the same auth token. PocketBase version used: v0.39.5
 * @module
 */

import { config } from './config.js';

/**
 * Singleton PocketBase client instance.
 * Initialised lazily on first call to getClient().
 * @type {import('pocketbase').default | null}
 */
let _client = null;

/**
 * Get or create the singleton PocketBase client instance (internal).
 * Business Logic: A single client is shared across the app to maintain
 * the auth token and avoid re-initialising the SDK. Created lazily so the
 * app boots without needing the server to be available.
 * @returns {import('pocketbase').default} The singleton PocketBase client instance.
 */
function getInternalClient() {
  if (!_client) {
    _client = new PocketBase(config.POCKETBASE_URL);
  }
  return _client;
}

/**
 * Export the raw PocketBase client for use by external modules
 * (e.g. the sync engine needs direct REST access to PB collections).
 * @returns {import('pocketbase').default} The PocketBase client instance.
 */
export function getClient() {
  return getInternalClient();
}

/**
 * Get the workspace ID from the currently authenticated user's PocketBase record.
 * Business Logic: The workspace ID is stored in the user's PocketBase record
 * under the `workspaceId` field (a custom field added to the built-in `users` 
 * collection via the PocketBase Admin UI). Falls back to null if not set or 
 * not authenticated.
 * @returns {string | null} The workspace UUID from the user's record, or null.
 */
export function getCurrentWorkspaceId() {
  const pb = getClient();
  const model = pb.authStore.model;
  if (model && model.workspaceId) {
    return model.workspaceId;
  }
  return null;
}

/**
 * Log in with email and password.
 * Business Logic: Authenticates against PocketBase. The SDK automatically
 * stores the auth token in localStorage via its built-in authStore.
 * In v0.39.x, `authWithPassword()` returns `{ token, record }` where `record`
 * is the deserialised user record with all custom fields (e.g. workspaceId).
 * @param {string} email - User email.
 * @param {string} password - User password.
 * @returns {Promise<object>} The authenticated user record (the `record` property from the auth response).
 * @throws {Error} If authentication fails.
 */
export async function login(email, password) {
  const pb = getClient();
  const authData = await pb.collection('users').authWithPassword(email, password);
  return authData.record;
}

/**
 * Create a new user account and automatically log in.
 * Business Logic: Creates a new user in PocketBase, which triggers automatic
 * login (PB's authWithPassword flow). The token is persisted by the SDK.
 * @param {string} email - User email.
 * @param {string} password - User password.
 * @param {string} name - Display name.
 * @returns {Promise<object>} The new user record (the `record` property from the auth response).
 * @throws {Error} If account creation fails.
 */
export async function createAccount(email, password, name) {
  const pb = getClient();

  // Create the user record in PocketBase, then log in automatically
  await pb.collection('users').create({
    email,
    password,
    passwordConfirm: password,
    name,
  });

  // Authenticate with the new credentials
  return await login(email, password);
}

/**
 * Log out the current user.
 * Business Logic: Clears the auth token from the SDK's authStore and
 * from localStorage. After this, the app is in guest mode.
 * @returns {void}
 */
export function logout() {
  const pb = getClient();
  pb.authStore.clear();
}

/**
 * Check whether a valid auth token exists.
 * Business Logic: Returns true if an auth token is stored in localStorage
 * and has not expired. Does NOT validate against the server — for a quick
 * check use autoRefresh().
 * @returns {boolean} True if a valid (non-expired) auth token exists.
 */
export function isAuthenticated() {
  const pb = getClient();
  return pb.authStore.isValid;
}

/**
 * Get the currently authenticated user record from the auth store.
 * Business Logic: PocketBase's authStore caches the deserialised user record
 * in its `model` property. This is distinct from the `record` property on
 * the auth response object (returned by authWithPassword()).
 * @returns {object | null} The user record from the auth store, or null if not authenticated.
 */
export function getUser() {
  const pb = getClient();
  return pb.authStore.model || null;
}

/**
 * Attempt to refresh the auth token on app boot.
 * Business Logic: Called on every app start. If a stored token exists,
 * tries to refresh it with the server. If the server is unreachable
 * (offline), the stored token is used as-is for the session.
 * @returns {Promise<boolean>} True if the token is valid after refresh.
 */
export async function autoRefresh() {
  const pb = getClient();
  if (!pb.authStore.isValid) return false;

  try {
    // Try to refresh the token with the server
    // In v0.39.x, authRefresh() validates the stored token and returns
    // a fresh one if the server is reachable
    await pb.collection('users').authRefresh();
    return true;
  } catch {
    // Server unreachable — keep the cached token for this session
    return pb.authStore.isValid;
  }
}