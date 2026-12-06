// Admin > Settings: the store's contact details.
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const FIELDS = ['whatsappNumber', 'email'];
  let saved = null;     // last saved settings (JSON string, for change detection)
  let wired = false;

  async function api(method, body) {
    const res = await fetch('/api/admin/settings', {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    // Signed out (session ended) or not the admin: show the sign-in form. Never reload the page here:
    // if the server keeps answering 401, a reload would just repeat forever.
    if (res.status === 401 || res.status === 403) {
      const msg = res.status === 401 ? 'Your session has ended. Please sign in again.' : (data.error || 'This account does not have admin access.');
      if (window.Admin) window.Admin.showLogin(msg);
      const e = new Error(msg); e.status = res.status; throw e;
    }
    if (!res.ok) { const e = new Error(data.error || 'Request failed.'); e.field = data.field; e.status = res.status; throw e; }
    return data;
  }

  function toast(msg) {
    let el = $('#toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('is-visible');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('is-visible'), 2800);
  }

  // ---------- Read / write the form ----------
  function collect() {
    const form = $('#settingsForm');
    const out = {};
    FIELDS.forEach((k) => { out[k] = form.elements[k].value.trim(); });
    return out;
  }

  function fill(s) {
    const form = $('#settingsForm');
    FIELDS.forEach((k) => { form.elements[k].value = s[k] ?? ''; });
    saved = JSON.stringify(collect());
    updateStatus();
  }

  const isDirty = () => saved !== null && JSON.stringify(collect()) !== saved;
  function updateStatus() {
    const dirty = isDirty();
    $('#setStatus').textContent = dirty ? 'Unsaved changes' : saved ? 'All changes saved' : '';
    $('#setStatus').classList.toggle('is-dirty', dirty);
    $('#setSave').disabled = !dirty;
  }

  function clearErrors() {
    $('#settingsError').textContent = '';
    $$('#settingsView .has-error').forEach((el) => el.classList.remove('has-error'));
    $$('#settingsView .field__error').forEach((el) => { if (el.id !== 'settingsError') el.textContent = ''; });
  }

  function showError(field, message) {
    $('#settingsError').textContent = message;
    if (!field) return;
    const el = $('#settingsForm').elements[field];
    const box = el && el.closest('.field');
    if (!box) return;
    box.classList.add('has-error');
    const err = $('.field__error', box); if (err) err.textContent = message;
    const input = $('input, select', box);
    if (input) { input.scrollIntoView({ block: 'center', behavior: 'smooth' }); input.focus({ preventScroll: true }); }
  }

  // ---------- Actions ----------
  async function save(e) {
    e.preventDefault();
    clearErrors();
    $('#setSave').disabled = true;
    $('#setSave').textContent = 'Saving…';
    try {
      fill(await api('PUT', collect()));
      toast('Settings saved. The website shows them straight away.');
    } catch (err) {
      showError(err.field, err.message);
      updateStatus();
    } finally { $('#setSave').textContent = 'Save settings'; }
  }

  function wire() {
    const form = $('#settingsForm');
    form.addEventListener('submit', save);
    form.addEventListener('input', (e) => {
      const box = e.target.closest('.has-error');
      if (box) { box.classList.remove('has-error'); const er = $('.field__error', box); if (er) er.textContent = ''; }
      updateStatus();
    });
    window.addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });
  }

  async function open() {
    if (!wired) { wire(); wired = true; }
    if (isDirty()) return; // keep unsaved edits when switching tabs
    clearErrors();
    try { fill(await api('GET')); }
    catch (err) {
      $('#settingsError').textContent = err.status === 404
        ? 'Settings are not available on the server yet. Restart the server (Ctrl+C, then npm start) and reload this page.'
        : err.message;
    }
  }

  window.AdminSettings = { open, isDirty };
})();
