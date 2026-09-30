import { supabase } from './supabase.js';
import { attachSpecular } from './specular-button.js';
import { calculatePasswordStrength } from './password-strength.js';
import { logAuditEvent } from './audit.js';
import { logger } from './logger.js';
import { ParticleSystem } from './particles.js';

// Auto-include cookies for all same-origin fetch calls (cookie-based auth)
const _originalFetch = window.fetch;
window.fetch = async (url, options = {}) => {
  if (typeof url === 'string' && url.startsWith('/')) {
    options.credentials = 'include';
  }
  return _originalFetch(url, options);
};

const TOAST_ICONS = {
  success: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l6 6L20 6"/></svg>',
  error: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

// Boundary validation for auth inputs (client-side UX layer only — Supabase
// Auth and /api/users/username/check enforce server-side; never trust these).
const MAX_EMAIL_LEN = 254;    // RFC 5321
const MAX_PASSWORD_LEN = 256; // well above any legit password, blocks MB pastes to the auth API
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,253}\.[^\s@<>"']{2,}$/;
const isValidEmail = (v) => {
  const s = String(v || '').trim();
  return s.length > 0 && s.length <= MAX_EMAIL_LEN && EMAIL_RE.test(s);
};

export class FormHandler {
  constructor(particleSystem) {
    this.particleSystem = particleSystem;
    this.togglePassword = document.getElementById('togglePassword');
    this.passwordInput = document.getElementById('passwordInput');
    this.emailInput = document.getElementById('emailInput');
    this.loginForm = document.getElementById('loginForm');
    this.loginBtn = document.getElementById('loginBtn');
    this.emailError = document.getElementById('emailError');
    this.passwordError = document.getElementById('passwordError');
    this.capsLockWarning = document.getElementById('capsLockWarning');
    this.toast = document.getElementById('toast');
    this.toastIcon = this.toast.querySelector('.toast-icon');
    this.toastMessage = this.toast.querySelector('.toast-message');
    this.strengthBar = document.getElementById('strengthBar');
    this.strengthLabel = document.getElementById('strengthLabel');
    this.forgotModal = document.getElementById('forgotModal');
    this.forgotForm = document.getElementById('forgotForm');
    this.forgotEmail = document.getElementById('forgotEmail');
    this.isRegisterMode = false;
    this.lastFocused = null;
    this.handleForgotEscape = (e) => {
      if (e.key === 'Escape') this.hideForgotModal();
    };

    this.init();
  }

  init() {
    logger.debug('FormHandler initializing');

    // Specular edge highlight on SIGN IN (theme-tinted, cursor-steered).
    // Reduced-motion returns a no-op; the button keeps its CSS look.
    try {
      attachSpecular(this.loginBtn, {
        radius: 5, lineColor: '#3ec9ff', baseColor: '#052e1b',
        intensity: 3, shineSize: 16, shineFade: 34, thickness: 3,
        speed: 0.35, followMouse: true, proximity: 250, autoAnimate: false,
      });
    } catch (err) {
      logger.warn('Specular edge unavailable', { error: err.message });
    }

    this.togglePassword.addEventListener('click', () => this.handleTogglePassword());
    this.passwordInput.addEventListener('keyup', (e) => this.handleCapsLock(e));
    this.passwordInput.addEventListener('input', () => this.updatePasswordStrength());
    this.emailInput.addEventListener('input', () => this.validateEmailRealtime());
    this.loginForm.addEventListener('submit', (e) => this.handleSubmit(e));

    const toggleLink = document.getElementById('authToggle');
    if (toggleLink) {
      toggleLink.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleMode();
      });
    }

    // Turnstile CAPTCHA callbacks (signup only)
    window.onTurnstileSuccess = (token) => {
      this.turnstileToken = token;
      const captchaError = document.getElementById('captchaError');
      if (captchaError) captchaError.textContent = '';
    };
    window.onTurnstileError = () => {
      this.turnstileToken = null;
      const captchaError = document.getElementById('captchaError');
      if (captchaError) captchaError.textContent = 'CAPTCHA verification failed. Please retry.';
    };
    window.onTurnstileExpired = () => {
      this.turnstileToken = null;
      const captchaError = document.getElementById('captchaError');
      if (captchaError) captchaError.textContent = 'CAPTCHA expired. Please retry.';
    };

    const resendLink = document.getElementById('resendLink');
    if (resendLink) {
      resendLink.addEventListener('click', (e) => this.handleResendVerification(e));
    }

    const forgotLink = document.getElementById('forgotPassword');
    if (forgotLink) {
      forgotLink.addEventListener('click', (e) => {
        e.preventDefault();
        this.showForgotModal();
      });
    }

    const cancelForgot = document.getElementById('cancelForgot');
    if (cancelForgot) {
      cancelForgot.addEventListener('click', () => this.hideForgotModal());
    }

    if (this.forgotForm) {
      this.forgotForm.addEventListener('submit', (e) => this.handleForgotPassword(e));
    }

    this.checkExistingSession();
    logger.debug('FormHandler initialized');
  }

  toggleMode() {
    this.isRegisterMode = !this.isRegisterMode;
    const title = document.querySelector('.login-card h1');
    const subtitle = document.querySelector('.login-card .subtitle');
    const btn = this.loginBtn.querySelector('.btn-text');
    const toggleLink = document.getElementById('authToggle');
    const usernameField = document.getElementById('usernameField');
    const consentField = document.getElementById('consentField');
    const extrasRow = document.querySelector('.extras-row');

    const captchaField = document.getElementById('captchaField');

    if (this.isRegisterMode) {
      title.textContent = 'CREATE ACCOUNT';
      subtitle.textContent = 'Create your account';
      btn.textContent = 'Register';
      toggleLink.textContent = 'Sign in';
      this.passwordInput.setAttribute('autocomplete', 'new-password');
      if (usernameField) usernameField.style.display = 'block';
      if (consentField) consentField.style.display = 'block';
      if (captchaField) captchaField.style.display = 'block';
      // Remember-me / Forgot? belong to sign-in only.
      if (extrasRow) extrasRow.style.display = 'none';
    } else {
      title.textContent = 'SYSTEM ACCESS';
      subtitle.textContent = 'Sign in to your account';
      btn.textContent = 'Sign In';
      this.passwordInput.setAttribute('autocomplete', 'current-password');
      if (usernameField) usernameField.style.display = 'none';
      if (consentField) consentField.style.display = 'none';
      if (captchaField) captchaField.style.display = 'none';
      if (extrasRow) extrasRow.style.display = '';
    }

    this.clearErrors();
  }

  async checkExistingSession() {
    // Cookie session (not local tokens): a valid cookie means signed in even
    // though the memory-only Supabase client starts empty every page load.
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json().catch(() => ({}));
      if (data && data.ok && data.authenticated) {
        logger.info('Existing session found');
        this.showDashboard();
      }
    } catch (err) {
      logger.warn('Session check failed', { error: err.message });
    }
  }

  showDashboard() {
    window.location.href = '/app.html';
  }

  async handleLogout() {
    await logAuditEvent('logout');
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch { /* cookie may already be gone — continue to local purge */ }
    try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
    localStorage.removeItem('zaplabs_token');
    location.reload();
  }

  showToast(message, type = 'success') {
    this.toast.className = `toast ${type}`;
    this.toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    this.toastIcon.innerHTML = type === 'success' ? TOAST_ICONS.success : TOAST_ICONS.error;
    this.toastMessage.textContent = message;
    this.toast.classList.add('show');
    setTimeout(() => this.toast.classList.remove('show'), 3000);
  }

  handleTogglePassword() {
    const type = this.passwordInput.type === 'password' ? 'text' : 'password';
    this.passwordInput.type = type;
    const show = type === 'password';
    this.togglePassword.textContent = show ? 'SHOW' : 'HIDE';
    this.togglePassword.setAttribute('aria-label', show ? 'Show password' : 'Hide password');
  }

  handleCapsLock(e) {
    if (e && typeof e.getModifierState === 'function') {
      if (e.getModifierState('CapsLock')) {
        this.capsLockWarning.classList.add('visible');
      } else {
        this.capsLockWarning.classList.remove('visible');
      }
    }
  }

  updatePasswordStrength() {
    const result = calculatePasswordStrength(this.passwordInput.value);
    this.strengthBar.style.width = `${result.percentage}%`;
    this.strengthBar.style.backgroundColor = result.color;
    this.strengthLabel.textContent = result.label;
    this.strengthLabel.style.color = result.color;
  }

  validateEmailRealtime() {
    this.emailError.textContent = '';
    this.emailInput.classList.remove('error', 'success');

    const v = this.emailInput.value.trim();
    if (v && !isValidEmail(v)) {
      this.emailError.textContent = 'invalid format';
    } else if (isValidEmail(v)) {
      this.emailInput.classList.add('success');
    }
  }

  clearErrors() {
    this.emailInput.classList.remove('error', 'success');
    this.passwordInput.classList.remove('error', 'success');
    this.emailError.textContent = '';
    this.passwordError.textContent = '';
  }

  showForgotModal() {
    this.lastFocused = document.activeElement;
    this.forgotModal.classList.add('show');
    this.forgotEmail.focus();
    document.addEventListener('keydown', this.handleForgotEscape);
  }

  hideForgotModal() {
    this.forgotModal.classList.remove('show');
    this.forgotEmail.value = '';
    document.removeEventListener('keydown', this.handleForgotEscape);
    if (this.lastFocused && typeof this.lastFocused.focus === 'function') {
      this.lastFocused.focus();
    }
  }

  async handleForgotPassword(e) {
    e.preventDefault();
    const email = String(this.forgotEmail.value || '').trim();

    if (!isValidEmail(email)) {
      this.showToast('Please enter a valid email', 'error');
      return;
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset.html`,
      });

      if (error) throw error;

      await logAuditEvent('password_reset_request', { email });
      this.showToast('If an account exists for this email, a reset link has been sent', 'success');
      this.hideForgotModal();
    } catch (err) {
      // Generic to the user (no account-enumeration oracle); detail stays in the log.
      logger.warn('Password reset failed', { error: err.message });
      this.showToast("Couldn't send reset link. Try again shortly.", 'error');
    }
  }

  async handleSubmit(e) {
    e.preventDefault();
    this.clearErrors();

    if (this.isRegisterMode) {
      await this.handleRegister();
    } else {
      await this.handleLogin();
    }
  }

  // Hand freshly-issued Supabase tokens to the server once: it validates them
  // and sets the httpOnly cookie session. Tokens are then purged from JS
  // memory (local sign-out) so nothing persistable remains client-side.
  // Remember-me only controls cookie persistence (session vs 30-day cookie).
  async establishServerSession(session, remember, captchaToken = null) {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        remember: !!remember,
        captchaToken: captchaToken || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not establish session');
    try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* ignore */ }
  }

  async handleLogin() {
    if (!this.validateEmail() || !this.validatePassword()) {
      return;
    }

    this.loginBtn.classList.add('loading');
    this.loginBtn.disabled = true;

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: this.emailInput.value,
        password: this.passwordInput.value,
      });

      if (error) {
        await logAuditEvent('failed_login', {
          email: this.emailInput.value,
          reason: error.message,
        });
        throw error;
      }

      await logAuditEvent('login');
      logger.info('Login successful');

      // Establish the cookie session BEFORE celebrating: a failure here must
      // not redirect into the app unauthenticated.
      try {
        const remember = document.getElementById('rememberMe')?.checked || false;
        await this.establishServerSession(data.session, remember);
      } catch (err) {
        logger.error('Session establish failed', { error: err.message });
        this.loginBtn.classList.remove('loading');
        this.loginBtn.disabled = false;
        this.showToast('Sign-in succeeded but the session could not start. Try again.', 'error');
        return;
      }

      this.loginBtn.classList.remove('loading');
      this.loginBtn.classList.add('success');
      this.loginBtn.querySelector('.btn-text').textContent = 'LINK ESTABLISHED';
      this.showToast('Access granted', 'success');
      this.particleSystem.create();

      setTimeout(() => this.showDashboard(), 1500);
    } catch (err) {
      logger.error('Login failed', { error: err.message });
      this.loginBtn.classList.remove('loading');
      this.loginBtn.disabled = false;
      // Fully generic: even "email not confirmed" would let anyone probe which
      // addresses are registered. Unconfirmed users use Resend below instead.
      this.showToast('Invalid email or password.', 'error');
    }
  }

  // Non-oracle verification resend: identical success UI whether or not the
  // address is registered or confirmed — the server/Supabase decides silently.
  async handleResendVerification(e) {
    if (e) e.preventDefault();
    const email = this.emailInput.value.trim();
    if (!isValidEmail(email)) {
      this.showToast('Enter your email above first', 'error');
      this.emailInput.focus();
      return;
    }
    try {
      await supabase.auth.resend({
        type: 'signup',
        email,
        options: { redirectTo: `${window.location.origin}/app.html#/dashboard` },
      });
    } catch (err) {
      logger.warn('Verification resend failed', { error: err.message });
    }
    this.showToast('If an account exists for this email, a verification link has been sent', 'success');
  }

  async handleRegister() {
    const usernameInput = document.getElementById('usernameInput');
    const username = usernameInput ? usernameInput.value : '';
    const email = this.emailInput.value;
    const password = this.passwordInput.value;

    if (!username || username.length < 3) {
      this.showToast('Username must be at least 3 characters', 'error');
      return;
    }

    // Defense-in-depth against stored XSS: usernames are shown across the app, so
    // restrict them to a safe charset (letters, digits, _ . -) up to 24 chars.
    // Output is still HTML-escaped everywhere it renders — this is the second layer.
    if (!/^[A-Za-z0-9_.-]{3,24}$/.test(username)) {
      this.showToast('Username: 3–24 chars, letters/numbers/_.- only', 'error');
      return;
    }

    // Check if username is already taken. Fail OPEN: the server enforces
    // uniqueness (409 on race); a 400/429/error here must never block with a
    // misleading "taken". Only an explicit available:false blocks.
    try {
      const chk = await fetch(`/api/users/username/check?username=${encodeURIComponent(username)}`);
      const data = await chk.json().catch(() => null);
      if (chk.ok && data && data.ok === true && data.available === false) {
        this.showToast('Username already taken', 'error');
        return;
      }
    } catch { /* proceed — server will reject if duplicate */ }

    if (!this.validateEmail() || !this.validatePassword()) {
      return;
    }

    // Public-launch requirement: explicit agreement to Terms + Privacy before an account is created.
    const consent = document.getElementById('consentCheckbox');
    if (consent && !consent.checked) {
      this.showToast('Please accept the Terms & Privacy Policy to register', 'error');
      const err = document.getElementById('consentError');
      if (err) err.textContent = 'Required to create an account.';
      return;
    }

    // CAPTCHA required for signup
    if (!this.turnstileToken) {
      this.showToast('Please complete the CAPTCHA', 'error');
      const captchaError = document.getElementById('captchaError');
      if (captchaError) captchaError.textContent = 'CAPTCHA is required.';
      return;
    }

    this.loginBtn.classList.add('loading');
    this.loginBtn.disabled = true;

    try {
      logger.info('Attempting signup');

      const { data, error } = await supabase.auth.signUp({
        email: email,
        password: password,
        options: {
          data: { username },
          redirectTo: `${window.location.origin}/app.html#/dashboard`,
        },
      });

      if (error) {
        throw error;
      }

      if (data?.user?.identities?.length === 0) {
        throw new Error('Email already registered');
      }

      await logAuditEvent('register');

      // No-confirm instances return a session immediately: establish the
      // cookie and go straight in (same hardening as password login).
      if (data.session) {
        try {
          await this.establishServerSession(data.session, false, this.turnstileToken);
        } catch (err) {
          logger.error('Session establish failed', { error: err.message });
          this.loginBtn.classList.remove('loading');
          this.loginBtn.disabled = false;
          this.showToast('Account created but the session could not start. Sign in.', 'error');
          setTimeout(() => { this.toggleMode(); this.resetForm(); }, 2000);
          return;
        }
        this.loginBtn.classList.remove('loading');
        this.loginBtn.classList.add('success');
        this.loginBtn.querySelector('.btn-text').textContent = 'ACCOUNT CREATED';
        this.showToast('Account created!', 'success');
        this.particleSystem.create();
        setTimeout(() => this.showDashboard(), 1500);
        return;
      }

      this.loginBtn.classList.remove('loading');
      this.loginBtn.classList.add('success');
      this.loginBtn.querySelector('.btn-text').textContent = 'ACCOUNT CREATED';
      this.showToast('Account created! Check your email to verify.', 'success');
      this.particleSystem.create();

      setTimeout(() => {
        this.toggleMode();
        this.resetForm();
      }, 2000);
    } catch (err) {
      // No PII in logs (email / user object stay out of console + memory store).
      logger.error('Registration failed', { error: err.message });

      let errorMsg = 'Registration failed. Try again.';
      if (err.message?.includes('already registered')) {
        errorMsg = 'Email already registered';
      } else if (err.message?.includes('valid email')) {
        errorMsg = 'Invalid email format';
      } else if (err.message?.includes('password')) {
        errorMsg = 'Password too weak';
      } else if (err.status === 500) {
        errorMsg = 'Server error. Please try again later.';
      }

      this.loginBtn.classList.remove('loading');
      this.loginBtn.disabled = false;
      this.showToast(errorMsg, 'error');
    }
  }

  validateEmail() {
    const v = this.emailInput.value.trim();
    if (!v) {
      this.emailInput.classList.add('error');
      this.emailError.textContent = 'required';
      return false;
    } else if (!isValidEmail(v)) {
      this.emailInput.classList.add('error');
      this.emailError.textContent = 'invalid format';
      return false;
    }
    this.emailInput.value = v; // store the trimmed value so auth gets clean input
    this.emailInput.classList.add('success');
    return true;
  }

  validatePassword() {
    if (!this.passwordInput.value) {
      this.passwordInput.classList.add('error');
      this.passwordError.textContent = 'required';
      return false;
    } else if (this.passwordInput.value.length < 6) {
      this.passwordInput.classList.add('error');
      this.passwordError.textContent = 'min 6 characters';
      return false;
    } else if (this.passwordInput.value.length > MAX_PASSWORD_LEN) {
      this.passwordInput.classList.add('error');
      this.passwordError.textContent = `max ${MAX_PASSWORD_LEN} characters`;
      return false;
    }
    this.passwordInput.classList.add('success');
    return true;
  }

  resetForm() {
    this.loginBtn.classList.remove('success');
    this.loginBtn.disabled = false;
    this.loginBtn.querySelector('.btn-text').textContent = 'Sign In';
    this.emailInput.classList.remove('success');
    this.passwordInput.classList.remove('success');
    this.emailInput.value = '';
    this.passwordInput.value = '';
    this.emailError.textContent = '';
    this.passwordError.textContent = '';
    this.strengthBar.style.width = '0%';
    this.strengthLabel.textContent = '';
  }
}

new FormHandler(new ParticleSystem('particlesCanvas'));
