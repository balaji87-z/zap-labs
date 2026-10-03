/* Contact form (P2 §7.7): client validation mirrors server rules, submit posts
   JSON to /api/studio/contact, success REPLACES the form, errors land on one
   alert line (role=alert) so screen readers get a single clean message.
   The hidden honeypot is submitted as-is — the server fakes success for bots,
   which also lets the test harness drive the happy path with no side effects. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOPICS = ['general', 'feedback', 'bug', 'press', 'partnership', 'education', 'other'];

function setError(fieldEl, message) {
  const field = fieldEl.closest('.field');
  if (!field) return;
  field.classList.add('error');
  fieldEl.setAttribute('aria-invalid', 'true');
  const help = field.querySelector('.help');
  if (help) {
    // Remember the friendly default so clearErrors can restore it.
    if (help.dataset.rest == null) help.dataset.rest = help.textContent;
    if (!help.id) help.id = `${fieldEl.id}-error`;
    help.textContent = message;
    fieldEl.setAttribute('aria-describedby', help.id);
  }
}

function clearErrors(form) {
  form.querySelectorAll('.field.error').forEach((f) => {
    f.classList.remove('error');
    const help = f.querySelector('.help');
    if (help && help.dataset.rest != null) help.textContent = help.dataset.rest;
  });
  form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
}

function validate(form) {
  clearErrors(form);
  const name = form.querySelector('#c-name');
  const email = form.querySelector('#c-email');
  const topic = form.querySelector('#c-topic');
  const message = form.querySelector('#c-message');
  const checks = [
    [name, name.value.trim() ? '' : 'Name is required.'],
    [email, !email.value.trim() ? 'Email is required.' : (EMAIL_RE.test(email.value.trim()) ? '' : 'That email address does not look right.')],
    [topic, TOPICS.includes(topic.value) ? '' : 'Pick a topic from the list.'],
    [message, !message.value.trim() ? 'Say something first — the message is empty.' : (message.value.length > 4000 ? 'Message is too long (4000 characters max).' : '')],
  ];
  const firstBad = checks.find(([, err]) => err);
  if (!firstBad) return true;
  checks.filter(([, err]) => err).forEach(([el, err]) => setError(el, err));
  firstBad[0].focus();
  return false;
}

export function init(root) {
  const form = root.querySelector('#contact-form');
  if (!form || form.dataset.bound) return;
  form.dataset.bound = '1';

  const errorBox = root.querySelector('#form-error');
  const errorText = errorBox ? errorBox.querySelector('span') : null;
  const success = root.querySelector('#form-success');
  const submit = form.querySelector('button[type="submit"]');
  const submitLabel = submit ? submit.querySelector('.btn-label') : null;
  const spinner = submit ? submit.querySelector('.trace-spinner') : null;

  const showError = (msg) => {
    if (!errorBox || !errorText) return;
    errorText.textContent = msg;
    errorBox.classList.add('show');
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (errorBox) errorBox.classList.remove('show');
    if (!validate(form)) {
      showError('Please fix the highlighted fields above.');
      window.zsTrack?.('contact_invalid', {});
      return;
    }

    const payload = {
      name: form.querySelector('#c-name').value.trim(),
      email: form.querySelector('#c-email').value.trim(),
      topic: form.querySelector('#c-topic').value,
      message: form.querySelector('#c-message').value.trim(),
      website: (form.querySelector('#c-website') || {}).value || '',
    };

    if (submit) {
      submit.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      if (submitLabel) submitLabel.textContent = 'Sending…';
      if (spinner) spinner.hidden = false;
    }

    try {
      const r = await fetch('/api/studio/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await r.json().catch(() => null);
      if (r.ok && data && data.ok) {
        form.hidden = true;
        if (success) success.classList.add('show');
        window.zsTrack?.('contact_submit', { topic: payload.topic });
        window.announce?.('Message sent — we will get back to you.');
        return;
      }
      const msg = (data && data.error) || 'We could not send that — please try again.';
      showError(msg);
      window.zsTrack?.('contact_submit_error', { status: r.status });
    } catch (err) {
      showError('Network hiccup — check your connection and try again.');
      window.zsTrack?.('contact_submit_error', { status: 0 });
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.removeAttribute('aria-busy');
        if (submitLabel) submitLabel.textContent = 'Send message';
        if (spinner) spinner.hidden = true;
      }
    }
  });
}
