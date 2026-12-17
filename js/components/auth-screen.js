// @ts-check
/**
 * Auth Screen Web Component — blocking full-screen gate shown while logged out.
 * Business Logic: A visitor without a PocketBase session has no family data to
 * show, so the app presents only the login / create-account form. The shell
 * behind the screen is made inert by app.js, which means nothing can be opened
 * or edited until a session exists. The form reuses the shared auth field
 * styles from css/components/auth-sheets.css.
 * @module
 */

import { STRINGS, t } from '../strings/i18n.js';
import { login, createAccount } from '../store.js';

/**
 * Which form the screen currently shows.
 * @typedef {'login' | 'create'} AuthMode
 */

/**
 * Auth Screen Web Component class.
 * @augments HTMLElement
 */
export class AuthScreen extends HTMLElement {
  /** @type {AuthMode} */
  #mode = 'login';

  /** @type {boolean} */
  #listenersBound = false;

  /** @type {HTMLFormElement | null} */
  #form = null;

  /** @type {HTMLButtonElement | null} */
  #submitBtn = null;

  /** @type {HTMLParagraphElement | null} */
  #errorEl = null;

  /** Construct the component. */
  constructor() {
    super();
  }

  /**
   * Render the initial form and keep its labels in sync with the language.
   * Business Logic: The element is static in index.html, so the listener is
   * bound once; a language switch re-renders the form in the active language.
   * @returns {void}
   */
  connectedCallback() {
    if (!this.hasChildNodes()) this.#render();
    if (!this.#listenersBound) {
      this.#listenersBound = true;
      document.addEventListener('language-changed', () => this.#render());
    }
  }

  /**
   * Show the gate in the requested mode.
   * Business Logic: Called by the auth gate on boot and logout, and by the
   * Settings guest card (create mode). The form is only rebuilt when the mode
   * changes, so a repeated auth event never wipes what the user already typed.
   * @param {AuthMode} [mode] - Which form to display (defaults to login).
   * @returns {void}
   */
  show(mode = 'login') {
    const wasHidden = this.hidden;
    const modeChanged = this.#mode !== mode;
    this.#mode = mode;
    if (wasHidden || modeChanged || !this.hasChildNodes()) this.#render();
    this.hidden = false;
    if (wasHidden || modeChanged) {
      const selector = mode === 'create' ? '#auth-name' : '#auth-email';
      const focusTarget = /** @type {HTMLInputElement | null} */ (this.querySelector(selector));
      focusTarget?.focus();
    }
  }

  /**
   * Hide the gate once a session exists.
   * @returns {void}
   */
  hide() {
    this.hidden = true;
  }

  /**
   * Build the login or create-account form for the current mode.
   * @returns {void}
   */
  #render() {
    const isCreate = this.#mode === 'create';
    const loginStrings = STRINGS.auth.loginSheet;
    const createStrings = STRINGS.auth.createAccountSheet;

    const title = isCreate ? createStrings.subheading : loginStrings.title;
    const subtitle = isCreate ? createStrings.subtitle : STRINGS.auth.loggedOut.subtitle;
    const emailLabel = isCreate ? createStrings.emailLabel : loginStrings.emailLabel;
    const emailPlaceholder = isCreate ? createStrings.emailPlaceholder : loginStrings.emailPlaceholder;
    const passwordLabel = isCreate ? createStrings.passwordLabel : loginStrings.passwordLabel;
    const passwordPlaceholder = isCreate
      ? createStrings.passwordPlaceholder
      : loginStrings.passwordPlaceholder;
    const submitLabel = isCreate ? createStrings.createBtn : loginStrings.loginBtn;
    const submitIcon = isCreate ? createStrings.createBtnIcon : loginStrings.loginBtnIcon;
    const switchText = isCreate ? createStrings.haveAccount : loginStrings.noAccount;
    const switchLink = isCreate ? createStrings.loginLink : loginStrings.createLink;

    const nameField = isCreate
      ? `
            <div class="auth-field">
              <label class="auth-label" for="auth-name">${createStrings.nameLabel}</label>
              <div class="auth-input-wrap">
                <input class="auth-input" type="text" id="auth-name" name="name"
                  placeholder="${createStrings.namePlaceholder}" autocomplete="name" />
                <span class="auth-input-icon material-symbols-outlined">person</span>
              </div>
            </div>`
      : '';

    this.innerHTML = `
      <section class="auth-screen" role="dialog" aria-modal="true" aria-labelledby="auth-screen-title">
        <div class="auth-screen__card">
          <div class="auth-hero">
            <div class="auth-hero__icon">
              <span class="material-symbols-outlined">kitchen</span>
            </div>
            <h1 class="auth-hero__heading" id="auth-screen-title">${title}</h1>
            <p class="auth-hero__subtitle">${subtitle}</p>
          </div>
          <p class="auth-error auth-error--hidden" id="auth-error" aria-live="polite"></p>
          <form class="auth-form" id="auth-form" novalidate>${nameField}
            <div class="auth-field">
              <label class="auth-label" for="auth-email">${emailLabel}</label>
              <div class="auth-input-wrap">
                <input class="auth-input" type="email" id="auth-email" name="email"
                  placeholder="${emailPlaceholder}" autocomplete="email" />
                <span class="auth-input-icon material-symbols-outlined">mail</span>
              </div>
            </div>
            <div class="auth-field">
              <label class="auth-label" for="auth-password">${passwordLabel}</label>
              <div class="auth-input-wrap">
                <input class="auth-input" type="password" id="auth-password" name="password"
                  placeholder="${passwordPlaceholder}" autocomplete="${isCreate ? 'new-password' : 'current-password'}" />
                <button class="auth-password-toggle" type="button" id="auth-password-toggle" aria-label="Toggle password visibility">
                  <span class="material-symbols-outlined" id="auth-password-icon">visibility_off</span>
                </button>
              </div>
            </div>
            <button class="auth-submit-btn" type="submit" id="auth-submit">
              ${submitLabel}
              <span class="material-symbols-outlined">${submitIcon}</span>
            </button>
          </form>
          <div class="auth-switch">
            <p class="auth-switch__text">${switchText}</p>
            <button class="auth-switch__link" id="auth-switch-link" type="button">${switchLink}</button>
          </div>
        </div>
      </section>
    `;

    this.#form = /** @type {HTMLFormElement | null} */ (this.querySelector('#auth-form'));
    this.#submitBtn = /** @type {HTMLButtonElement | null} */ (this.querySelector('#auth-submit'));
    this.#errorEl = /** @type {HTMLParagraphElement | null} */ (this.querySelector('#auth-error'));

    this.#form?.addEventListener('submit', (e) => void this.#handleSubmit(e));
    this.querySelector('#auth-password-toggle')?.addEventListener('click', () => this.#togglePassword());
    this.querySelector('#auth-switch-link')?.addEventListener('click', () => {
      this.show(isCreate ? 'login' : 'create');
    });
  }

  /**
   * Handle form submission for login or account creation.
   * Business Logic: Validates the required fields, calls the store's auth API and
   * shows the welcome snackbar. A successful call already dispatches
   * 'auth-changed', so the auth gate and router hide this screen and mount the app.
   * @param {Event} e - Submit event.
   * @returns {Promise<void>} Resolves when the request finished.
   */
  async #handleSubmit(e) {
    e.preventDefault();
    if (!this.#form) return;

    const isCreate = this.#mode === 'create';
    const nameInput = /** @type {HTMLInputElement | null} */ (this.#form.querySelector('#auth-name'));
    const emailInput = /** @type {HTMLInputElement | null} */ (this.#form.querySelector('#auth-email'));
    const passwordInput = /** @type {HTMLInputElement | null} */ (this.#form.querySelector('#auth-password'));

    const name = nameInput?.value.trim() || '';
    const email = emailInput?.value.trim() || '';
    const password = passwordInput?.value || '';

    if (!email || !password || (isCreate && !name)) {
      const template = isCreate
        ? STRINGS.auth.createAccountSheet.errorRequired
        : STRINGS.auth.loginSheet.errorRequired;
      this.#showError(t(template));
      return;
    }

    if (this.#submitBtn) this.#submitBtn.disabled = true;
    try {
      const user = isCreate ? await createAccount(name, email, password) : await login(email, password);
      this.hide();
      const snackbar = /** @type {{ show?: (message: string, options?: object) => void } | null} */ (
        /** @type {unknown} */ (document.querySelector('app-snackbar'))
      );
      if (snackbar && typeof snackbar.show === 'function') {
        const template = isCreate
          ? STRINGS.auth.createAccountSheet.success
          : STRINGS.auth.loginSheet.success;
        snackbar.show(t(template, { name: user.name }));
      }
    } catch (err) {
      this.#showError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      if (this.#submitBtn) this.#submitBtn.disabled = false;
    }
  }

  /**
   * Show an error message inside the form.
   * @param {string} message - Text to display.
   * @returns {void}
   */
  #showError(message) {
    if (!this.#errorEl) return;
    this.#errorEl.textContent = message;
    this.#errorEl.classList.remove('auth-error--hidden');
  }

  /**
   * Toggle the password field between hidden and visible text.
   * @returns {void}
   */
  #togglePassword() {
    const pwInput = /** @type {HTMLInputElement | null} */ (this.querySelector('#auth-password'));
    const icon = this.querySelector('#auth-password-icon');
    if (!pwInput || !icon) return;
    const isPassword = pwInput.type === 'password';
    pwInput.type = isPassword ? 'text' : 'password';
    icon.textContent = isPassword ? 'visibility' : 'visibility_off';
  }
}

customElements.define('auth-screen', AuthScreen);