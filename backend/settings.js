// Store settings edited from Admin > Settings: the contact details shown on the website.
// Values from .env / config.js are the starting defaults; anything saved in the admin is stored in
// the settings table (key 'store') and takes precedence. Saved settings are applied to the shared
// `config` object, so the site uses them straight away (no restart needed).
import { config } from './config.js';
import { createDocuments } from '../database/index.js';

class SettingsError extends Error {
  constructor(field, message) { super(message); this.field = field; }
}

/** Returns { value } or { error, field }. Unknown keys (e.g. from older versions) are dropped. */
export function validateSettings(input) {
  try {
    const src = input && typeof input === 'object' ? input : {};

    let whatsappNumber = String(src.whatsappNumber ?? '').replace(/\D/g, '');
    if (whatsappNumber.length === 10) whatsappNumber = `91${whatsappNumber}`; // a plain Indian mobile number
    if (whatsappNumber && (whatsappNumber.length < 11 || whatsappNumber.length > 15)) throw new SettingsError('whatsappNumber', 'Enter a mobile number with country code, e.g. 91 98765 43210.');

    const email = String(src.email ?? '').trim().toLowerCase();
    if (email && (email.length > 150 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email))) throw new SettingsError('email', 'Enter a valid email address.');

    return { value: { whatsappNumber, email } };
  } catch (err) {
    if (err instanceof SettingsError) return { error: err.message, field: err.field };
    throw err;
  }
}

const fromConfig = () => ({ whatsappNumber: config.shop.whatsappNumber, email: config.shop.email });

export function createSettingsStore(db) {
  const doc = createDocuments(db).settings;
  let current = null; // null = nothing saved yet

  return {
    async load() {
      let stored;
      try { stored = await doc.read(); } catch { return; }
      if (stored === undefined) return; // nothing saved yet: keep .env defaults
      const v = validateSettings(stored);
      if (v.error) { console.warn(`Saved store settings: ${v.error} (${v.field}); using .env defaults.`); return; }
      current = v.value;
      Object.assign(config.shop, current);
    },
    get: () => current || fromConfig(),
    async save(next) {
      current = next;
      Object.assign(config.shop, current);
      await doc.write(current);
      return current;
    }
  };
}
