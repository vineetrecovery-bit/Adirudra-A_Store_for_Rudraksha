// Express application: static storefront + JSON API.
// Customers browse, fill a cart and place an order, signed in or as guests (payment is still to be
// integrated: see "Payment part to be integrated" below); a guest checkout
// creates a customer account from the phone number and email. The admin manages customers,
// products, orders, shipping (Shiprocket), store settings and the website.
import express from 'express';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { quote, PricingError } from './pricing.js';
import { validateCustomer, validateProduct, INDIAN_STATES } from './validate.js';
// ==================== Payment part to be integrated ====================
// import { createRazorpayOrder, verifyPaymentSignature } from './razorpay.js';
import { createShiprocket, ShiprocketError, orderStatusFor } from './shiprocket.js';
import { createAuth, ownsOrder, passwordProblem } from './auth.js';
import { DEFAULTS, HEADING_FONTS, BODY_FONTS, validateSite, findRetiredPlaceholder, themeCss, fontsUrl } from './site.js';
import { saveProductMedia } from './uploads.js';
import { createSettingsStore, validateSettings } from './settings.js';
import { createMediaStore } from '../database/index.js';
import { nowIst } from '../database/time.js';

const PUBLIC_DIR = fileURLToPath(new URL('../frontend/', import.meta.url));

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];
const PAYMENT_STATUSES = ['unpaid', 'paid']; // no refunds for now

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const safeEqual = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Fields the storefront is allowed to see.
// `image` is the first photo (used on product cards); `media` is every photo and video in order.
const publicProduct = ({ id, slug, name, category, type, origin, mukhi, size, weight, price, rarity, featured, certified, verification, media, description, keywords, createdAt }) => ({
  id, slug, name, category, type, origin, mukhi, size, weight, price, rarity, featured, certified, verification,
  image: (media.find((m) => m.type === 'image') || {}).url || '',
  media: media.map(({ type, url, mime }) => ({ type, url, mime })),
  description, keywords, createdAt
});

// An order as the admin sees it: everything except the customer's private link token.
const adminOrder = ({ token, ...o }) => o;

// What a customer sees about their own order (no internal fields, no access token).
const publicOrder = (o) => ({
  id: o.id, createdAt: o.createdAt, status: o.status, paymentStatus: o.paymentStatus, payment: o.payment,
  customer: o.customer, items: o.items, subtotal: o.subtotal, discount: o.discount, coupon: o.coupon,
  shipping: o.shipping, total: o.total,
  tracking: o.shipment?.awb ? { awb: o.shipment.awb, courier: o.shipment.courierName, status: o.shipment.status, url: o.shipment.trackingUrl } : null,
  // ==================== Payment part to be integrated ====================
  // Let the customer retry an abandoned payment from the order page:
  // razorpay: o.paymentStatus === 'unpaid' && o.status !== 'cancelled' && o.razorpayOrderId && config.razorpay.enabled
  //   ? { keyId: config.razorpay.keyId, orderId: o.razorpayOrderId, amount: Math.round(o.total * 100), currency: 'INR' } : null
  razorpay: null
});

// Parcel weight and size for the courier. Turned off for now: every order uses one standard parcel
// (the default box from config.shipping, packaging + one item's weight). Shiprocket re-weighs at pickup.
const standardParcel = () => {
  const s = config.shipping;
  return { weightKg: (s.packagingGrams + s.defaultItemGrams) / 1000, ...s.defaultBox };
};
// Worked out the parcel from the products' weights and sizes (item weights + packaging, in the
// largest item's box):
// function parcelFor(lines, productsById) {
//   const s = config.shipping;
//   let grams = s.packagingGrams;
//   const box = { ...s.defaultBox };
//   for (const l of lines) {
//     const p = productsById.get(l.id) || {};
//     grams += (p.weightGrams || s.defaultItemGrams) * l.qty;
//     if (p.lengthCm) box.lengthCm = Math.max(box.lengthCm, p.lengthCm);
//     if (p.breadthCm) box.breadthCm = Math.max(box.breadthCm, p.breadthCm);
//     if (p.heightCm) box.heightCm = Math.max(box.heightCm, p.heightCm);
//   }
//   return { weightKg: Math.round(grams) / 1000, ...box };
// }

function newOrderId() {
  // The date part is the Indian date (the server's own clock may be in UTC).
  const ymd = nowIst().slice(2, 10).replace(/-/g, '');
  return `ADR-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// Wrap async handlers so thrown errors reach the error middleware.
const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createApp(db, siteStore, settingsStore = createSettingsStore(db), media = createMediaStore({ dataDir: config.dataDir, r2: config.r2 }), shiprocket = createShiprocket()) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(express.json({ limit: '100kb' }));

  // Basic security headers.
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN'
    });
    next();
  });

  const { currentUser, requireUser, requireAdmin, accountForCheckout, signup, login, logout, me } = createAuth(db);

  // Pricing reads products synchronously, so load them first and hand it a lookup.
  async function productLookup() {
    const byId = new Map((await db.products.list()).map((p) => [p.id, p]));
    return { byId, getProduct: (id) => byId.get(id) };
  }

  // Records a courier status on the order and moves it to shipped/delivered when that applies.
  async function applyCourierStatus(order, srStatus) {
    if (!srStatus || order.status === 'cancelled') return order;
    const now = nowIst();
    const shipment = { ...order.shipment, status: String(srStatus).slice(0, 40) };
    const changes = { shipment };
    const next = orderStatusFor(srStatus);
    if (next === 'shipped' && order.status !== 'shipped' && order.status !== 'delivered') { changes.status = 'shipped'; shipment.shippedAt = shipment.shippedAt || now; }
    if (next === 'delivered' && order.status !== 'delivered') { changes.status = 'delivered'; shipment.deliveredAt = now; shipment.shippedAt = shipment.shippedAt || now; }
    if (shipment.status === order.shipment.status && !changes.status) return order;
    changes.history = [...order.history, { at: now, status: changes.status || order.status, note: `Courier: ${shipment.status}` }];
    return db.orders.update(order.id, changes);
  }

  // ======================= Storefront API =======================
  const api = express.Router();

  api.get('/config', (req, res) => {
    res.json({
      whatsappNumber: config.shop.whatsappNumber,
      email: config.shop.email,
      states: INDIAN_STATES,
      // ==================== Payment part to be integrated ====================
      // razorpay: config.razorpay.enabled ? { keyId: config.razorpay.keyId } : null
      razorpay: null
    });
  });

  api.get('/products', route(async (req, res) => {
    res.json((await db.products.list()).filter((p) => p.active !== false).map(publicProduct));
  }));

  api.get('/products/:id', route(async (req, res) => {
    const p = await db.products.get(req.params.id);
    if (!p || p.active === false) return res.status(404).json({ error: 'Product not found.' });
    res.json(publicProduct(p));
  }));

  // Cart preview: authoritative prices and total.
  api.post('/quote', route(async (req, res) => {
    const { items = [] } = req.body || {};
    const { getProduct } = await productLookup();
    res.json(quote(items, { getProduct }));
  }));

  // ---------- Accounts ----------
  api.post('/auth/signup', route(signup));
  api.post('/auth/login', route(login));
  api.post('/auth/logout', logout);
  api.get('/auth/me', route(me));

  // The signed-in customer's own orders, newest first (token included so the order page opens).
  api.get('/account/orders', requireUser, route(async (req, res) => {
    res.json((await db.orders.listByUser(req.user.id)).filter((o) => ownsOrder(req.user, o)).map((o) => ({ ...publicOrder(o), token: o.token })));
  }));

  // Checkout, signed in or as a guest: save the order against the customer's account (made from the
  // phone number and email if there isn't one). The order is saved as pending / unpaid; taking the
  // payment is still to be integrated.
  api.post('/orders', route(async (req, res) => {
    const { items, customer, password = '' } = req.body || {};
    const cust = validateCustomer(customer);
    const fields = { ...cust.errors };
    if (password && passwordProblem(password)) fields.password = passwordProblem(password);
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check your details.', fields });

    const { byId, getProduct } = await productLookup();
    const q = quote(items, { getProduct, strict: true });
    if (!q.lines.length) return res.status(400).json({ error: 'Your cart is empty.' });

    const account = await accountForCheckout(req, res, cust.value, password);
    const now = nowIst();
    const order = {
      id: newOrderId(),
      userId: account.user?.id || null,
      placedAsGuest: !['signed-in', 'created', 'claimed'].includes(account.status),
      token: crypto.randomBytes(24).toString('base64url'),
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      paymentStatus: 'unpaid',
      payment: 'upi',
      customer: cust.value,
      shippingAddress: null, // ship to the billing address
      // SKU, HSN and weight are copied onto each line, so the order still has them for the
      // courier even if the product is edited or removed later.
      items: q.lines.map(({ id, name, price, qty, total }) => {
        const p = byId.get(id);
        return { id, sku: p.sku, name, hsn: p.hsnCode || '', price, qty, total, weightGrams: p.weightGrams || null };
      }),
      // No coupons or shipping charges; the discount/shipping fields stay for older orders.
      subtotal: q.total, discount: 0, coupon: null, shipping: 0, total: q.total,
      package: standardParcel(), // was parcelFor(q.lines, byId)
      history: [{ at: now, status: 'pending', note: 'Order placed' }]
    };

    // ==================== Payment part to be integrated ====================
    // Until then the order is just saved; the admin collects payment and marks it paid by hand.
    // The Razorpay version created a payment order here:
    /*
    if (config.razorpay.enabled) {
      try {
        const rp = await createRazorpayOrder({ amountRupees: order.total, receipt: order.id, notes: { orderId: order.id } });
        order.razorpayOrderId = rp.id;
        razorpay = { keyId: config.razorpay.keyId, orderId: rp.id, amount: rp.amount, currency: rp.currency };
      } catch (err) {
        console.error(err);
        return res.status(502).json({ error: 'Payment service is unavailable right now. Please try again in a few minutes.' });
      }
    }
    */
    const razorpay = null;

    await db.orders.create(order);
    // account: 'signed-in' | 'created' | 'created-guest' | 'claimed' | 'existing' | 'none' (see accountForCheckout).
    res.status(201).json({ id: order.id, token: order.token, total: order.total, razorpay, account: account.status });
  }));

  // An order can be opened with the private token issued at checkout, from the account it belongs
  // to, or by the admin.
  async function loadOrderForCustomer(req, res) {
    const order = await db.orders.get(req.params.id);
    const token = String(req.query.token || req.body?.token || '');
    const user = order && (await currentUser(req));
    const ok = order && (safeEqual(token, order.token) || user?.role === 'admin' || ownsOrder(user, order));
    if (!ok) { res.status(404).json({ error: 'Order not found.' }); return null; }
    return order;
  }

  api.get('/orders/:id', route(async (req, res) => {
    const order = await loadOrderForCustomer(req, res);
    if (order) res.json(publicOrder(order));
  }));

  // ==================== Payment part to be integrated ====================
  // Payment success callback. The Razorpay version verified the signature before marking the order paid:
  /*
  api.post('/orders/:id/pay', route(async (req, res) => {
    const order = await loadOrderForCustomer(req, res);
    if (!order) return;
    if (order.paymentStatus === 'paid') return res.json(publicOrder(order));
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (!config.razorpay.enabled || orderId !== order.razorpayOrderId || !verifyPaymentSignature({ orderId, paymentId, signature })) {
      return res.status(400).json({ error: 'Payment could not be verified. If money was deducted, contact us with your order number.' });
    }
    const updated = await db.orders.update(order.id, {
      paymentStatus: 'paid', status: 'confirmed', razorpayPaymentId: paymentId,
      history: [...order.history, { at: nowIst(), status: 'confirmed', note: `Paid online (${paymentId})` }]
    });
    res.json(publicOrder(updated));
  }));
  */

  // Shiprocket tracking webhook (Shiprocket > Settings > API > Webhooks). The URL must not contain
  // the word "shiprocket", hence the neutral path. Always answers 200 so Shiprocket doesn't retry forever.
  api.post('/delivery-updates', route(async (req, res) => {
    const expected = config.shiprocket.webhookToken;
    if (!expected || !safeEqual(String(req.get('x-api-key') || ''), expected)) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    const { order_id: orderId, awb, current_status: status } = req.body || {};
    let order = orderId ? await db.orders.get(String(orderId)) : null;
    if (!order && awb) order = (await db.orders.list()).find((o) => o.shipment.awb === String(awb)) || null;
    if (order && (!awb || !order.shipment.awb || order.shipment.awb === String(awb))) await applyCourierStatus(order, status);
    res.json({ ok: true });
  }));

  // ======================= Admin API =======================
  const admin = express.Router();

  admin.get('/me', route(async (req, res) => {
    const user = await currentUser(req);
    res.json({ admin: user?.role === 'admin', signedIn: Boolean(user), enabled: (await db.users.list()).some((u) => u.role === 'admin'), editsContent: config.admin.editsContent });
  }));
  admin.use(requireAdmin);

  // For now the admin can change only products, orders/customers and the website's colours and fonts
  // (config.admin.editsContent, ADMIN_EDITS_CONTENT in .env). Routes that change anything else refuse.
  const contentEditing = (req, res, next) => (config.admin.editsContent ? next()
    : res.status(403).json({ error: 'Editing this is turned off for now. Only products, orders, colours and fonts can be changed.' }));

  // ---------- Customers (read-only; passwords are never sent) ----------
  admin.get('/users', route(async (req, res) => {
    const counts = await db.orders.countByUser();
    res.json((await db.users.list())
      .map((u) => ({ id: u.id, name: u.name, phone: u.phone, email: u.email || '', role: u.role, hasPassword: Boolean(u.passwordHash), createdAt: u.createdAt, orders: counts.get(u.id) || 0 }))
      .sort((a, b) => (a.role === b.role ? b.createdAt.localeCompare(a.createdAt) : a.role === 'admin' ? -1 : 1)));
  }));

  admin.get('/groups', route(async (req, res) => res.json(await db.groups.list())));

  // ---------- Orders ----------
  async function findOrder(req, res) {
    const order = await db.orders.get(req.params.id);
    if (!order) res.status(404).json({ error: 'Order not found.' });
    return order;
  }

  admin.get('/orders', route(async (req, res) => {
    res.json((await db.orders.list()).map(adminOrder));
  }));

  admin.patch('/orders/:id', route(async (req, res) => {
    const order = await findOrder(req, res);
    if (!order) return;
    const { status, paymentStatus, note } = req.body || {};
    const changes = {};
    if (status !== undefined) {
      if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
      if (order.status === 'cancelled' && status !== 'cancelled') return res.status(400).json({ error: 'A cancelled order cannot be reopened.' });
      changes.status = status;
    }
    if (paymentStatus !== undefined) {
      // An older order may still say 'refunded'; it can keep that, but nothing new can be set to it.
      if (!PAYMENT_STATUSES.includes(paymentStatus) && paymentStatus !== order.paymentStatus) return res.status(400).json({ error: 'Invalid payment status.' });
      changes.paymentStatus = paymentStatus;
    }
    // Cancelling also cancels the Shiprocket order (if one was made) so the courier doesn't come.
    let courierNote = '';
    if (changes.status === 'cancelled' && order.status !== 'cancelled' && order.shipment.orderId && shiprocket.enabled) {
      try { await shiprocket.cancel(order.shipment.orderId); changes.shipment = { ...order.shipment, status: 'CANCELED' }; courierNote = ' · Shiprocket order cancelled'; }
      catch (err) { console.error(err); courierNote = ' · Could not cancel on Shiprocket, cancel it there'; }
    }
    const entry = { at: nowIst(), status: changes.status || order.status, note: (typeof note === 'string' && note.trim() ? note.trim().slice(0, 300) : 'Updated by admin') + courierNote };
    res.json(adminOrder(await db.orders.update(order.id, { ...changes, history: [...order.history, entry] })));
  }));

  // Send an order to Shiprocket: create it, assign a courier (AWB), book the pickup, get the label.
  // Safe to press again after a failure: finished steps are skipped.
  admin.post('/orders/:id/ship', route(async (req, res) => {
    let order = await findOrder(req, res);
    if (!order) return;
    if (!shiprocket.enabled) return res.status(400).json({ error: 'Shiprocket is not set up. Add SHIPROCKET_EMAIL and SHIPROCKET_PASSWORD to .env and restart.' });
    if (order.status === 'cancelled') return res.status(400).json({ error: 'This order is cancelled.' });
    if (order.status === 'pending' || order.paymentStatus !== 'paid') {
      return res.status(400).json({ error: 'Only confirmed, paid orders can be shipped. Update the payment first.' });
    }
    const had = order.shipment;
    const save = async (shipment) => { order = await db.orders.update(order.id, { shipment }); };
    let error = null;
    try { await shiprocket.ship(order, save); }
    catch (err) { if (!(err instanceof ShiprocketError)) console.error(err); error = err instanceof ShiprocketError ? err.message : 'Could not reach Shiprocket. Please try again.'; }
    const sh = order.shipment;
    if (sh.awb && !had.awb) {
      order = await db.orders.update(order.id, { history: [...order.history, { at: nowIst(), status: order.status, note: `Sent to Shiprocket · ${sh.courierName || 'Courier'} AWB ${sh.awb}` }] });
    }
    res.status(error ? 502 : 200).json(error ? { error, order: adminOrder(order) } : adminOrder(order));
  }));

  // Fetch the latest courier status from Shiprocket (in case a webhook was missed).
  admin.post('/orders/:id/track', route(async (req, res) => {
    const order = await findOrder(req, res);
    if (!order) return;
    if (!order.shipment.awb) return res.status(400).json({ error: 'This order has no AWB yet.' });
    let status;
    try { status = await shiprocket.track(order.shipment.awb); }
    catch (err) { return res.status(502).json({ error: err instanceof ShiprocketError ? err.message : 'Could not reach Shiprocket.' }); }
    res.json(adminOrder(await applyCourierStatus(order, status)));
  }));

  // ---------- Products ----------
  const fieldErrors = (res, fields) => res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  const skuTaken = async (sku, exceptId) => (await db.products.list()).some((p) => p.id !== exceptId && p.sku === sku);

  // Removes media files that a product no longer lists (ignores files still used elsewhere).
  async function deleteUnusedMedia(before, after = []) {
    const keep = new Set(after.map((m) => m.url));
    const dropped = before.filter((m) => !keep.has(m.url));
    if (!dropped.length) return;
    // A file can be listed on more than one product; keep it while any product still uses it.
    const inUse = new Set((await db.products.list()).flatMap((p) => p.media.map((m) => m.url)));
    for (const m of dropped) {
      if (!inUse.has(m.url)) await media.remove(m).catch((err) => console.warn(`Could not delete ${m.url}: ${err.message}`));
    }
  }

  admin.get('/products', route(async (req, res) => res.json(await db.products.list())));

  admin.post('/products', route(async (req, res) => {
    const v = validateProduct(req.body);
    if (v.errors) return fieldErrors(res, v.errors);
    const all = await db.products.list();
    const nextNum = all.reduce((m, p) => Math.max(m, Number(String(p.id).replace(/\D/g, '')) || 0), 0) + 1;
    const id = `AR-${String(nextNum).padStart(3, '0')}`;
    const sku = v.value.sku || id;
    if (await skuTaken(sku)) return fieldErrors(res, { sku: 'Another product already uses this SKU.' });
    res.status(201).json(await db.products.create({ id, category: 'Rudraksha', ...v.value, sku, slug: slugify(v.value.name) }));
  }));

  admin.patch('/products/:id', route(async (req, res) => {
    const current = await db.products.get(req.params.id);
    if (!current) return res.status(404).json({ error: 'Product not found.' });
    const v = validateProduct(req.body, { partial: true });
    if (v.errors) return fieldErrors(res, v.errors);
    if (v.value.name) v.value.slug = slugify(v.value.name);
    if ('sku' in v.value) {
      v.value.sku = v.value.sku || current.id;
      if (await skuTaken(v.value.sku, current.id)) return fieldErrors(res, { sku: 'Another product already uses this SKU.' });
    }
    const updated = await db.products.update(current.id, v.value);
    if (v.value.media) await deleteUnusedMedia(current.media, updated.media);
    res.json(updated);
  }));

  admin.delete('/products/:id', route(async (req, res) => {
    // Products that appear in orders are hidden instead of deleted, so order history stays intact.
    if (await db.orders.usesProduct(req.params.id)) {
      const p = await db.products.update(req.params.id, { active: false });
      return p ? res.json({ archived: true }) : res.status(404).json({ error: 'Product not found.' });
    }
    const p = await db.products.get(req.params.id);
    if (!p || !(await db.products.remove(req.params.id))) return res.status(404).json({ error: 'Product not found.' });
    await deleteUnusedMedia(p.media);
    res.json({ deleted: true });
  }));

  // Upload one product photo or video (raw file body). Returns a media item to add to the
  // product's `media` list; the product is saved separately (PATCH /products/:id).
  admin.post('/media', express.raw({ type: ['image/*', 'video/*', 'application/octet-stream'], limit: config.media.maxVideoBytes }), route(async (req, res) => {
    const r = await saveProductMedia(media, req.body);
    if (r.error) return res.status(400).json({ error: r.error });
    res.status(201).json(r.item);
  }));

  // ---------- Store settings (contact details) ----------
  // Off for now (see contentEditing): contact details come from .env and any settings saved earlier.
  admin.get('/settings', contentEditing, (req, res) => res.json(settingsStore.get()));

  admin.put('/settings', contentEditing, route(async (req, res) => {
    const v = validateSettings(req.body);
    if (v.error) return res.status(400).json({ error: v.error, field: v.field });
    res.json(await settingsStore.save(v.value));
  }));

  // ---------- Website editor ----------
  const siteState = () => ({ site: siteStore.get(), history: siteStore.history() });

  admin.get('/site', (req, res) => {
    res.json({ ...siteState(), defaults: DEFAULTS, options: { headingFonts: HEADING_FONTS, bodyFonts: BODY_FONTS }, editsContent: config.admin.editsContent });
  });

  admin.put('/site', route(async (req, res) => {
    // For now only the colours and fonts (theme) can be changed; everything else stays as it is.
    const body = config.admin.editsContent ? req.body : { ...siteStore.get(), theme: req.body?.theme };
    const v = validateSite(body);
    if (v.error) return res.status(400).json({ error: v.error, field: v.field });
    const stale = findRetiredPlaceholder(v.value);
    if (stale) return res.status(400).json({ error: 'Shipping amounts are no longer used. Remove {freeShippingOver} or {shippingFee} from this text.', field: stale });
    await siteStore.save(v.value, 'Before save');
    res.json(siteState());
  }));

  // Version history and "reset everything" change the website's content, so they are off for now.
  admin.post('/site/restore', contentEditing, route(async (req, res) => {
    if (!(await siteStore.restore(String(req.body?.id || '')))) return res.status(404).json({ error: 'That version no longer exists.' });
    res.json(siteState());
  }));

  admin.post('/site/reset', contentEditing, route(async (req, res) => {
    await siteStore.reset();
    res.json(siteState());
  }));

  app.use('/api/admin', admin);
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ======================= Files and pages =======================
  // Product photos and videos saved on this server. (Website images such as the logo and hero
  // background are in frontend/assets with the code.) Range requests let videos be scrubbed.
  app.use('/uploads', express.static(media.localDir, {
    maxAge: '30d', immutable: true, fallthrough: false,
    setHeaders: (res) => res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'")
  }));

  // Storefront pages get the current theme, fonts and site content injected, so there's no flash
  // of default styles. The admin page is served as-is so a bad colour choice can't make it unusable.
  const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // JSON safe to embed in a <script> tag (no '</script>' breakout, no raw line separators).
  const LINE_SEP = String.fromCharCode(0x2028); const PARA_SEP = String.fromCharCode(0x2029);
  const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').split(LINE_SEP).join('\\u2028').split(PARA_SEP).join('\\u2029');
  const pageCache = new Map();

  async function renderPage(name) {
    let html = pageCache.get(name);
    if (!html || !config.isProd) {
      try { html = await readFile(path.join(PUBLIC_DIR, `${name}.html`), 'utf8'); } catch { return null; }
      pageCache.set(name, html);
    }
    const site = siteStore.get();
    const head = `<style id="site-theme">${themeCss(site.theme)}</style>\n<script>window.SITE=${safeJson(site)};</script>\n`;
    html = html
      .replace(/https:\/\/fonts\.googleapis\.com\/css2\?[^"]+/, escHtml(fontsUrl(site.theme)))
      .replace('</head>', `${head}</head>`);
    if (name === 'index') {
      html = html
        .replace(/<title>[^<]*<\/title>/, `<title>${escHtml(site.seo.title)}</title>`)
        .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escHtml(site.seo.description)}">`);
    }
    return html;
  }

  app.get(/^\/(?:([a-z0-9-]+)(?:\.html)?)?\/?$/, route(async (req, res, next) => {
    const name = req.params[0] || 'index';
    if (name === 'admin') return next();
    const html = await renderPage(name);
    if (!html) return next();
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  }));

  app.use(express.static(PUBLIC_DIR, { extensions: ['html'], maxAge: config.isProd ? '1h' : 0 }));
  app.use(route(async (req, res) => {
    res.status(404).type('html').send((await renderPage('404')) || 'Not found');
  }));

  // ======================= Errors =======================
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof PricingError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: `That file is too large (photos max ${config.media.maxImageBytes / 1048576} MB, videos max ${config.media.maxVideoBytes / 1048576} MB).` });
    // e.g. a missing /uploads/ file (express.static with fallthrough: false).
    if (err.status === 404 || err.statusCode === 404) return res.status(404).type('text').send('Not found');
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}
