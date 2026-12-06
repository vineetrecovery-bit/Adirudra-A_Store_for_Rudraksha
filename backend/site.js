// Website settings: theme (colours, fonts, rounding) and editable content.
// Stored in the settings table (keys 'site' and 'site_history'); edited from Admin > Website. Every save is validated
// against DEFAULTS (same shape, same types) so the storefront can always render it.
import { createDocuments } from '../database/index.js';
import { nowIst } from '../database/time.js';

export const HEADING_FONTS = ['Cormorant Garamond', 'Playfair Display', 'EB Garamond', 'Lora', 'Cinzel', 'Marcellus', 'DM Serif Display', 'Libre Baskerville'];
export const BODY_FONTS = ['Inter', 'DM Sans', 'Lato', 'Mulish', 'Nunito Sans', 'Poppins', 'Source Sans 3', 'Work Sans'];
export const TRUST_ICONS = ['shield', 'truck', 'return', 'card', 'star', 'leaf', 'gift', 'phone'];
export const SECTION_IDS = ['trust', 'categories', 'featured', 'authenticity', 'faq'];
// Sort choices on the shop page. The ids are fixed (the shop knows how to sort by each one);
// the admin picks which ones show, in what order, and what they're called. The first one shown is the default.
export const SORT_OPTIONS = [
  { id: 'featured', label: 'Sort: Featured', enabled: true },
  { id: 'price-asc', label: 'Price: low to high', enabled: true },
  { id: 'price-desc', label: 'Price: high to low', enabled: true },
  { id: 'mukhi', label: 'Mukhi: low to high', enabled: true },
  { id: 'name', label: 'Name: A–Z', enabled: true },
  { id: 'newest', label: 'Newest first', enabled: false },
  { id: 'mukhi-desc', label: 'Mukhi: high to low', enabled: false },
  { id: 'rarity', label: 'Rarest first', enabled: false },
  { id: 'name-desc', label: 'Name: Z–A', enabled: false }
];
// Filters in the shop page's side column, same idea: fixed ids, admin picks which show, the order and the headings.
export const FILTER_OPTIONS = [
  { id: 'search', label: 'Search', enabled: true },
  { id: 'type', label: 'Type', enabled: true },
  { id: 'origin', label: 'Origin', enabled: true },
  { id: 'rarity', label: 'Rarity', enabled: true },
  { id: 'price', label: 'Price (₹)', enabled: true }
];

export const DEFAULTS = {
  theme: {
    colors: {
      paper: '#f8f5ef', surface: '#fffdf9', ink: '#241b15', muted: '#6f6258', line: '#e4d9cc',
      walnut: '#3a2b22', bronze: '#80552a', gold: '#d5ad7c', dark: '#2b1d15', onPrimary: '#ffffff'
    },
    fonts: { heading: 'Cormorant Garamond', body: 'Inter' },
    radius: 0
  },
  brand: { name: 'ADIRUDRA', logo: 'assets/logo.png' },
  announcement: { enabled: false, text: 'Free shipping across India · Every bead lab certified', link: 'shop.html' },
  nav: { home: 'Home', shop: 'Shop all', malas: 'Malas', bracelets: 'Bracelets', authenticity: 'Authenticity', searchPlaceholder: 'Search by mukhi, origin, mala, bracelet…' },
  seo: {
    title: 'Adirudra — Authentic Rudraksha Store',
    description: 'Shop authentic, lab-certified Rudraksha beads, malas, bracelets and pendants from Nepal and Indonesia.'
  },
  hero: {
    eyebrow: 'Certified · Energised · Shipped across India',
    title: 'Sacred beads, honestly sourced.',
    lead: 'Authentic Rudraksha from the Himalayan slopes of Nepal and the islands of Indonesia — each one lab-tested and delivered with its certificate.',
    primaryLabel: 'Shop the collection', primaryLink: 'shop.html',
    secondaryLabel: 'How we verify every bead', secondaryLink: '#authenticity',
    image: 'assets/hero-rudraksha.jpg'
  },
  sections: SECTION_IDS.map((id) => ({ id, enabled: true })),
  trust: {
    items: [
      { icon: 'shield', title: 'Lab certified', text: 'Certificate with every bead' },
      { icon: 'truck', title: 'Free shipping', text: 'On every order across India' },
      { icon: 'return', title: '7-day returns', text: "If it isn't right, send it back" },
      { icon: 'card', title: 'Secure payment', text: 'UPI, cards & netbanking' }
    ]
  },
  categories: {
    kicker: 'Shop by form', title: 'Find your bead',
    intro: 'Wear it loose, strung as a mala for japa, or set in a pendant or bracelet for everyday wear.',
    labels: { looseBead: 'Loose beads', mala: 'Malas', bracelet: 'Bracelets', pendant: 'Pendants' }
  },
  featured: {
    kicker: 'The collection', title: 'Featured & rare',
    intro: "Hand-picked beads from this season's sourcing, including our rarest pieces.",
    linkLabel: 'View all products →', link: 'shop.html', count: 6
  },
  authenticity: {
    kicker: 'Our promise', title: 'Every bead, verified before it reaches you.',
    text: 'Counterfeit and treated beads are common. We source directly, test every piece and give each one a verification number you can check with us at any time.',
    linkLabel: 'Shop certified beads →', link: 'shop.html',
    steps: [
      { title: 'Direct sourcing', text: 'Collected from trusted growers in Nepal and Indonesia, never from bulk resellers.' },
      { title: 'Lab testing', text: 'X-ray and density tests confirm natural mukhis with no carving, filling or joins.' },
      { title: 'Certificate & ID', text: 'Each bead ships with a certificate and a unique verification number.' },
      { title: 'Energised & packed', text: 'Purified and energised with Vedic rituals, then sealed in protective packaging.' }
    ]
  },
  faq: {
    kicker: 'Good to know', title: 'Shipping & returns',
    items: [
      { q: 'How long does delivery take?', a: 'Orders ship within 1–2 working days and arrive in 3–7 days across India.' },
      { q: 'What is the return policy?', a: 'Unworn items can be returned within 7 days of delivery for a full refund.' },
      { q: 'How do I pay?', a: 'Pay securely online at checkout with UPI, cards, netbanking or wallets.' }
    ]
  },
  footer: {
    shopTitle: 'Shop', helpTitle: 'Help', contactTitle: 'Contact',
    cartLabel: 'Your cart', authenticityLabel: 'Authenticity', faqLabel: 'Shipping & returns', whatsappLabel: 'WhatsApp us',
    about: 'Authentic, lab-certified Rudraksha from Nepal and Indonesia. Every bead is inspected, energised and shipped with its certificate.',
    copyright: 'Adirudra. All rights reserved.',
    note: 'Prices include GST'
  },
  // Text on the other storefront pages. Order texts can use {name}, {email}, {phone} and {total}.
  pages: {
    shop: {
      title: 'The collection', intro: 'Authentic Rudraksha beads, malas, bracelets and pendants — every piece certified.',
      searchPlaceholder: 'Mukhi, origin, keyword…', emptyTitle: 'No products match', emptyText: 'Try removing a filter or searching for something else.',
      filtersButton: 'Filters', clearFiltersLabel: 'Clear all filters',
      sort: SORT_OPTIONS,
      filters: FILTER_OPTIONS
    },
    product: {
      relatedKicker: 'You may also like', relatedTitle: 'Related pieces', taxNote: 'Inclusive of all taxes',
      certified: 'Lab certificate included', inspected: 'Inspected for authenticity', shipping: 'Ships in 1–2 working days', returns: '7-day easy returns',
      askLabel: 'Ask about this bead on WhatsApp', notFoundTitle: 'Product not found', notFoundText: 'It may have sold out or the link is incorrect.'
    },
    cart: {
      title: 'Your cart', emptyTitle: 'Your cart is empty', emptyText: 'Explore certified Rudraksha beads, malas and bracelets.', emptyButton: 'Start shopping',
      summaryTitle: 'Order summary', checkoutButton: 'Proceed to checkout', freeShippingNote: 'Your order ships free.'
    },
    checkout: {
      title: 'Checkout', contactHeading: 'Contact', addressHeading: 'Delivery address', paymentHeading: 'Payment',
      onlineTitle: 'UPI / Cards / Netbanking', onlineText: 'Pay securely online with Razorpay: UPI, cards, netbanking or wallets.',
      onlineTextNoGateway: "We'll send a secure payment link to your phone and email once the order is placed.",
      accountNote: 'We save your details to an account under this mobile number. Add a password to sign in later and see your orders.',
      summaryTitle: 'Your order'
    },
    order: {
      thanks: 'Thank you, {name}', placedTitle: 'Your order is placed.', reservedTitle: 'Your order is reserved.', cancelledTitle: 'This order was cancelled.',
      paidText: "Payment received — thank you. We'll email {email} when it ships.",
      payNowText: "Your payment hasn't gone through yet. Complete it below to confirm your order.",
      payLinkText: "We'll send a secure payment link to {phone} and {email} shortly. Your order ships once payment is received.",
      cancelledText: 'If you have questions, contact us with your order number.',
      notFoundTitle: 'Order not found', notFoundText: 'Use the link from your order confirmation, or contact us with your order number.'
    },
    notFound: {
      kicker: '404', title: 'This page has wandered off.', text: 'The link may be broken or the page may have moved.',
      primaryLabel: 'Browse the shop', secondaryLabel: 'Back to home'
    }
  }
};

// ---------- Validation ----------
const LIST_LIMITS = { 'trust.items': [1, 6], 'authenticity.steps': [1, 6], 'faq.items': [0, 12] };
const LONG_TEXT = /^(lead|text|intro|about|description|a)$|Text(NoGateway)?$/;
const NUMBERS = { 'theme.radius': [0, 24], 'featured.count': [3, 12] };

const isColor = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
// Links: site pages, anchors, https URLs, mailto/tel. Never javascript: or data:.
const isLink = (v) => v === '' || /^(#[\w-]*|[\w-]+\.html([?#][^\s"'<>]*)?|\/[^\s"'<>]*|https:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+|tel:[+\d\s-]+)$/i.test(v);
const isImage = (v) => /^(assets\/[\w./-]+|\/uploads\/[\w.-]+|https:\/\/[^\s"'<>]+)$/i.test(v) && !v.includes('..');

class SiteError extends Error {
  constructor(field, message) { super(message); this.field = field; this.status = 400; }
}

// Shop sort options and filters: known ids only, each once. Options missing from a saved list (e.g. added
// in a later version of the store) are appended with their defaults, so older saves stay valid.
function cleanChoices(def, input, keyPath, { what, minEnabled }) {
  if (!Array.isArray(input)) throw new SiteError(keyPath, 'Expected a list.');
  const seen = new Set();
  const out = [];
  input.forEach((s, i) => {
    const d = def.find((x) => x.id === s?.id);
    if (!d || seen.has(d.id)) return;
    seen.add(d.id);
    const label = typeof s.label === 'string' ? s.label.trim() : '';
    if (!label) throw new SiteError(`${keyPath}.${i}.label`, `Give this ${what} a name.`);
    if (label.length > 60) throw new SiteError(`${keyPath}.${i}.label`, 'Keep this under 60 characters.');
    out.push({ id: d.id, label, enabled: Boolean(s.enabled) });
  });
  for (const d of def) if (!seen.has(d.id)) out.push(structuredClone(d));
  if (out.filter((s) => s.enabled).length < minEnabled) throw new SiteError(keyPath, `Keep at least one ${what} switched on.`);
  return out;
}

function clean(def, input, keyPath) {
  const key = keyPath.split('.').pop();

  if (Array.isArray(def)) {
    if (keyPath === 'sections') {
      if (!Array.isArray(input)) throw new SiteError(keyPath, 'Sections must be a list.');
      const ids = input.map((s) => s && s.id);
      if (ids.length !== SECTION_IDS.length || SECTION_IDS.some((id) => !ids.includes(id))) throw new SiteError(keyPath, 'Sections list is incomplete.');
      return input.map((s) => ({ id: s.id, enabled: Boolean(s.enabled) }));
    }
    if (keyPath === 'pages.shop.sort') return cleanChoices(def, input, keyPath, { what: 'sort option', minEnabled: 1 });
    if (keyPath === 'pages.shop.filters') return cleanChoices(def, input, keyPath, { what: 'filter', minEnabled: 0 });
    const [min, max] = LIST_LIMITS[keyPath] || [0, 20];
    if (!Array.isArray(input)) throw new SiteError(keyPath, 'Expected a list.');
    if (input.length < min || input.length > max) throw new SiteError(keyPath, `Add between ${min} and ${max} items.`);
    return input.map((item, i) => clean(def[0], item, `${keyPath}.${i}`));
  }

  if (def && typeof def === 'object') {
    const src = input && typeof input === 'object' ? input : {};
    const out = {};
    for (const k of Object.keys(def)) {
      const childPath = keyPath ? `${keyPath}.${k}` : k;
      // Items inside lists are validated against the template item, so use its path pattern for rules.
      out[k] = src[k] === undefined ? structuredClone(def[k]) : clean(def[k], src[k], childPath);
    }
    return out;
  }

  const rulePath = keyPath.replace(/\.\d+\./g, '.');
  if (typeof def === 'boolean') return Boolean(input);
  if (typeof def === 'number') {
    const [min, max] = NUMBERS[rulePath] || [0, 100];
    const n = Math.round(Number(input));
    if (!Number.isFinite(n) || n < min || n > max) throw new SiteError(keyPath, `Must be between ${min} and ${max}.`);
    return n;
  }
  // Strings
  if (typeof input !== 'string') throw new SiteError(keyPath, 'Expected text.');
  const v = input.trim();
  if (rulePath.startsWith('theme.colors.')) { if (!isColor(v)) throw new SiteError(keyPath, 'Use a colour like #2d211a.'); return v.toLowerCase(); }
  if (rulePath === 'theme.fonts.heading') { if (!HEADING_FONTS.includes(v)) throw new SiteError(keyPath, 'Choose a font from the list.'); return v; }
  if (rulePath === 'theme.fonts.body') { if (!BODY_FONTS.includes(v)) throw new SiteError(keyPath, 'Choose a font from the list.'); return v; }
  if (key === 'icon') { if (!TRUST_ICONS.includes(v)) throw new SiteError(keyPath, 'Choose an icon from the list.'); return v; }
  if (/link$/i.test(key)) { if (!isLink(v)) throw new SiteError(keyPath, 'Use a page (shop.html), an anchor (#faq) or an https:// link.'); return v; }
  if (key === 'image' || key === 'logo') { if (!isImage(v)) throw new SiteError(keyPath, 'Upload an image or use an https:// image link.'); return v; }
  const max = LONG_TEXT.test(key) ? 600 : 140;
  if (v.length > max) throw new SiteError(keyPath, `Keep this under ${max} characters.`);
  return v;
}

// The original line-drawing logo (assets/logo.svg) was replaced by the brand logo; saved settings
// that still point at it are moved to the new file.
const RETIRED_LOGOS = ['assets/logo.svg', '/assets/logo.svg'];

// Shipping charges and the free-shipping threshold were removed, so the {freeShippingOver} and
// {shippingFee} placeholders no longer exist. Saved texts still using the old defaults get the new
// ones. Other texts that still mention them are refused when the admin saves (see app.js), but are
// kept when loading, so one stale word never resets the whole saved design.
const RETIRED_TEXTS = new Map([
  ['Free shipping on orders over {freeShippingOver} · Every bead lab certified', DEFAULTS.announcement.text],
  ['On orders over {freeShippingOver}', DEFAULTS.trust.items[1].text]
]);
const RETIRED_PLACEHOLDER = /\{(freeShippingOver|shippingFee|codFee)\}/;

function retireTexts(value) {
  if (typeof value === 'string') return RETIRED_TEXTS.get(value) ?? value;
  if (Array.isArray(value)) return value.map(retireTexts);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, retireTexts(v)]));
  return value;
}

export function findRetiredPlaceholder(value, keyPath = '') {
  if (typeof value === 'string') return RETIRED_PLACEHOLDER.test(value) ? keyPath : null;
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = findRetiredPlaceholder(v, keyPath ? `${keyPath}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

export function validateSite(input) {
  try {
    const value = retireTexts(clean(DEFAULTS, input, ''));
    if (RETIRED_LOGOS.includes(value.brand.logo)) value.brand.logo = DEFAULTS.brand.logo;
    return { value };
  } catch (err) {
    if (err instanceof SiteError) return { error: err.message, field: err.field };
    throw err;
  }
}

// ---------- Theme CSS + font link, injected into every storefront page ----------
const cssVar = { paper: '--paper', surface: '--surface', ink: '--ink', muted: '--muted', line: '--line', walnut: '--walnut', bronze: '--bronze', gold: '--gold', dark: '--dark', onPrimary: '--on-primary' };

export function themeCss(theme) {
  const vars = Object.entries(theme.colors).map(([k, v]) => `${cssVar[k]}:${v}`);
  vars.push(`--serif:'${theme.fonts.heading}',Georgia,serif`, `--sans:'${theme.fonts.body}',Arial,sans-serif`, `--radius:${theme.radius}px`);
  return `:root{${vars.join(';')}}`;
}

export function fontsUrl(theme) {
  const fam = (name, weights) => `family=${name.replace(/ /g, '+')}:wght@${weights}`;
  const families = theme.fonts.heading === theme.fonts.body
    ? [fam(theme.fonts.heading, '400;500;600')]
    : [fam(theme.fonts.heading, '400;500;600'), fam(theme.fonts.body, '400;500;600')];
  return `https://fonts.googleapis.com/css2?${families.join('&')}&display=swap`;
}

// ---------- Storage with version history ----------
export function createSiteStore(db) {
  const docs = createDocuments(db);
  let site = structuredClone(DEFAULTS);
  let history = []; // [{ id, savedAt, site }], newest first, max 15

  async function load() {
    try {
      const stored = await docs.site.read();
      if (stored === undefined) {
        site = structuredClone(DEFAULTS);
      } else {
        // Re-validate so new default fields are filled in after upgrades.
        const v = validateSite(stored);
        site = v.value || structuredClone(DEFAULTS);
        if (v.error) console.warn(`Saved website content: ${v.error} (${v.field}); using defaults for the store look.`);
      }
    } catch { site = structuredClone(DEFAULTS); }
    try { history = (await docs.siteHistory.read()) ?? []; } catch { history = []; }
  }

  async function save(next, label = 'Saved') {
    history.unshift({ id: Date.now().toString(36), savedAt: nowIst(), label, site });
    history = history.slice(0, 15);
    site = next;
    await docs.siteHistory.write(history);
    await docs.site.write(site);
    return site;
  }

  return {
    load,
    get: () => site,
    save,
    history: () => history.map(({ id, savedAt, label }) => ({ id, savedAt, label })),
    async restore(id) {
      const entry = history.find((h) => h.id === id);
      if (!entry) return null;
      const v = validateSite(entry.site);
      return save(v.value || structuredClone(DEFAULTS), 'Before restore');
    },
    reset: () => save(structuredClone(DEFAULTS), 'Before reset to defaults')
  };
}
