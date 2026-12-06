// Run with: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.ADMIN_PHONE = '9000000001';
process.env.ADMIN_PASSWORD = 'test-password';
process.env.RAZORPAY_KEY_ID = '';
process.env.ADMIN_EDITS_CONTENT = 'true'; // most site tests exercise full editing; one test turns it off
const { config } = await import('../backend/config.js');
const { quote } = await import('../backend/pricing.js');
const { validateCustomer } = await import('../backend/validate.js');
const { openDatabase } = await import('../database/index.js');
const { createApp } = await import('../backend/app.js');
const { createSiteStore, DEFAULTS } = await import('../backend/site.js');
const { ensureAdmin } = await import('../backend/auth.js');

const customer = { name: 'Asha Verma', phone: '+91 98765 43210', email: 'asha@example.com', address: '12 MG Road', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' };

let server, base, dataDir, db, siteStore;
before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'adirudra-test-'));
  await copyFile(new URL('../database/seed-products.json', import.meta.url), path.join(dataDir, 'seed-products.json'));
  // TEST_DB_* runs the same tests against a real (empty) MySQL database instead of JSON files.
  const mysql = process.env.TEST_DB_HOST ? {
    host: process.env.TEST_DB_HOST, port: Number(process.env.TEST_DB_PORT || 3306), database: process.env.TEST_DB_NAME,
    user: process.env.TEST_DB_USER, password: process.env.TEST_DB_PASSWORD || ''
  } : null;
  db = openDatabase({ dataDir, mysql });
  await db.load();
  await ensureAdmin(db);
  process.env.DATA_DIR = dataDir;
  config.dataDir = dataDir;
  siteStore = createSiteStore(db);
  await siteStore.load();
  server = createApp(db, siteStore).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); await rm(dataDir, { recursive: true, force: true }); });

const call = async (p, { method = 'GET', body, cookie } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};

const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
const adminLogin = (password = 'test-password') => call('/api/auth/login', { method: 'POST', body: { phone: '9000000001', password } });

// ---------- Unit ----------
test('pricing: the total is price × quantity, with no coupons, shipping or fees', () => {
  const getProduct = (id) => ({ A: { id: 'A', name: 'A', price: 500 }, B: { id: 'B', name: 'B', price: 120, active: false } })[id];
  const q = quote([{ id: 'A', qty: 2 }, { id: 'A', qty: 1, coupon: 'X' }], { getProduct });
  assert.deepEqual(q.lines.map((l) => [l.id, l.qty, l.total]), [['A', 3, 1500]]);
  assert.equal(q.total, 1500);
  for (const k of ['subtotal', 'discount', 'shipping', 'coupon', 'codFee']) assert.equal(q[k], undefined, k);
});

test('pricing: no per-product quantity limit; unknown or hidden products are dropped or rejected', () => {
  const getProduct = (id) => ({ A: { id: 'A', name: 'A', price: 500 }, B: { id: 'B', name: 'B', price: 120, active: false } })[id];
  const q = quote([{ id: 'A', qty: 40 }, { id: 'nope', qty: 1 }, { id: 'B', qty: 1 }], { getProduct });
  assert.equal(q.lines[0].qty, 40);
  assert.equal(q.issues.length, 2);
  assert.equal(quote([{ id: 'A', qty: 40 }], { getProduct, strict: true }).total, 20000);
  assert.throws(() => quote([{ id: 'B', qty: 1 }], { getProduct, strict: true }), /no longer available/);
  assert.throws(() => quote([{ id: 'A', qty: 1e9 }], { getProduct, strict: true }), /Invalid cart item/);
});

test('validation: normalises Indian phone numbers and rejects bad PIN', () => {
  assert.equal(validateCustomer(customer).value.phone, '9876543210');
  assert.ok(validateCustomer({ ...customer, pincode: '012345' }).errors.pincode);
});

// ---------- API ----------
test('GET /api/products hides internal fields and has no stock information', async () => {
  const r = await call('/api/products');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 14);
  for (const k of ['stock', 'inStock', 'maxQty', 'sku', 'hsnCode']) assert.equal(r.body[0][k], undefined, k);
  assert.equal((await call('/api/config')).body.maxQtyPerItem, undefined);
});

test('POST /api/orders: guests check out, prices come from the server, order lookup needs the token', async () => {
  const r = await call('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-001', qty: 2, price: 1 }], payment: 'cod', customer } });
  assert.equal(r.status, 201);
  assert.equal(r.body.total, 1499 * 2); // client-sent price and payment method ignored
  assert.equal(r.body.razorpay, null); // Razorpay keys aren't set in tests
  assert.equal(r.body.account, 'created-guest'); // a customer account was made from the phone and email

  // Stored with everything the courier needs: customer, address, SKUs and the parcel.
  const saved = await db.orders.get(r.body.id);
  assert.equal(saved.payment, 'upi');
  assert.equal(saved.status, 'pending');
  assert.equal(saved.paymentStatus, 'unpaid');
  const account = await db.users.byPhone('9876543210');
  assert.deepEqual([account.role, account.name, account.email, account.passwordHash], ['user', 'Asha Verma', 'asha@example.com', '']);
  assert.equal(saved.userId, account.id);
  assert.equal(saved.placedAsGuest, true);
  assert.deepEqual(saved.customer, { ...customer, phone: '9876543210', address2: '', country: 'India', notes: '' });
  assert.equal(saved.shippingAddress, null);
  assert.deepEqual(saved.items[0], { id: 'AR-001', sku: 'AR-001', name: 'Five Mukhi Nepal Rudraksha', hsn: '', price: 1499, qty: 2, total: 2998, weightGrams: 8.2 });
  // Parcel size from product weights is off for now: every order gets the standard parcel.
  assert.deepEqual(saved.package, { weightKg: (config.shipping.packagingGrams + config.shipping.defaultItemGrams) / 1000, ...config.shipping.defaultBox });
  assert.deepEqual(saved.shipment.awb, null);
  // Times are Indian Standard Time, and the order ID carries the Indian date.
  assert.match(saved.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+05:30$/);
  assert.ok(Math.abs(Date.parse(saved.createdAt) - Date.now()) < 60_000);
  assert.match(saved.history[0].at, /\+05:30$/);
  assert.equal(saved.id.slice(4, 10), saved.createdAt.slice(2, 10).replace(/-/g, ''));

  assert.equal((await call(`/api/orders/${r.body.id}`)).status, 404); // no token
  assert.equal((await call(`/api/orders/${r.body.id}?token=wrong`)).status, 404);
  const ok = await call(`/api/orders/${r.body.id}?token=${r.body.token}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'pending');
  assert.equal(ok.body.token, undefined);
  // The admin can open any order without its token.
  assert.equal((await call(`/api/orders/${r.body.id}`, { cookie: cookieOf(await adminLogin()) })).status, 200);
});

test('POST /api/orders rejects invalid customer details, unknown products and nonsense quantities', async () => {
  const bad = await call('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-002', qty: 1 }], customer: { ...customer, phone: '123' } } });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.phone);
  assert.equal((await call('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-999', qty: 1 }], customer } })).status, 409);
  assert.equal((await call('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-002', qty: 1e9 }], customer } })).status, 400);
  assert.equal((await call('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-002', qty: 0 }], customer } })).status, 400);
  assert.equal((await call('/api/orders', { method: 'POST', body: { items: [], customer } })).status, 400);
});

test('admin: requires login, updates orders, cancelled orders stay cancelled', async () => {
  assert.equal((await call('/api/admin/orders')).status, 401);
  assert.equal((await adminLogin('nope')).status, 401);
  const login = await adminLogin();
  assert.equal(login.status, 200);
  const cookie = cookieOf(login);

  const orders = await call('/api/admin/orders', { cookie });
  assert.equal(orders.status, 200);
  const order = orders.body[0];
  assert.equal(order.token, undefined);

  const paid = await call(`/api/admin/orders/${order.id}`, { method: 'PATCH', cookie, body: { status: 'confirmed', paymentStatus: 'paid', note: 'Paid by link' } });
  assert.equal(paid.body.status, 'confirmed');
  assert.equal(paid.body.paymentStatus, 'paid');
  assert.equal(paid.body.token, undefined);
  assert.equal((await call(`/api/admin/orders/${order.id}`, { method: 'PATCH', cookie, body: { paymentStatus: 'cod' } })).status, 400);
  assert.equal((await call(`/api/admin/orders/${order.id}`, { method: 'PATCH', cookie, body: { paymentStatus: 'refunded' } })).status, 400); // no refunds for now
  await call(`/api/admin/orders/${order.id}`, { method: 'PATCH', cookie, body: { status: 'cancelled' } });
  const reopen = await call(`/api/admin/orders/${order.id}`, { method: 'PATCH', cookie, body: { status: 'confirmed' } });
  assert.equal(reopen.status, 400);
});

test('admin: create, edit and delete products with validation', async () => {
  const cookie = cookieOf(await adminLogin());
  const bad = await call('/api/admin/products', { method: 'POST', cookie, body: { name: 'X', price: 0 } });
  assert.equal(bad.status, 400);
  const created = await call('/api/admin/products', { method: 'POST', cookie, body: { name: 'Ten Mukhi Nepal Rudraksha', price: 9500, stock: 3, type: 'Loose Bead', mukhi: 10, origin: 'Nepal', rarity: 'Rare' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.id, 'AR-015');
  assert.equal(created.body.stock, undefined); // no inventory: a stock count sent by the client is ignored
  const edited = await call(`/api/admin/products/${created.body.id}`, { method: 'PATCH', cookie, body: { price: 9900 } });
  assert.equal(edited.body.price, 9900);
  assert.equal((await call('/api/products/AR-015')).body.price, 9900);
  const del = await call('/api/admin/products/AR-015', { method: 'DELETE', cookie });
  assert.equal(del.body.deleted, true);
});

test('verifies Razorpay signatures', async () => {
  config.razorpay.keySecret = 'secret';
  const { verifyPaymentSignature } = await import('../backend/razorpay.js');
  const signature = crypto.createHmac('sha256', 'secret').update('order_1|pay_1').digest('hex');
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature }), true);
  assert.equal(verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_2', signature }), false);
  config.razorpay.keySecret = '';
});

// ---------- Website editor ----------
const adminCookie = async () => cookieOf(await adminLogin());

test('site: pages are served with the saved theme and content injected', async () => {
  const cookie = await adminCookie();
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: DEFAULTS })).status, 401);
  const site = structuredClone(DEFAULTS);
  site.theme.colors.walnut = '#123456';
  site.theme.fonts.heading = 'Playfair Display';
  site.hero.title = 'New </script><b>headline</b>';
  site.seo.title = 'My "Store"';
  const saved = await call('/api/admin/site', { method: 'PUT', cookie, body: site });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.history.length, 1);
  // Kept in the settings table: the live site under 'site', the previous version under 'site_history'.
  assert.equal((await db.settings.get('site')).theme.colors.walnut, '#123456');
  assert.equal((await db.settings.get('site_history')).length, 1);
  assert.match((await db.settings.get('site_history'))[0].savedAt, /\+05:30$/);

  const html = await (await fetch(base + '/')).text();
  assert.match(html, /--walnut:#123456/);
  assert.match(html, /family=Playfair\+Display/);
  assert.match(html, /<title>My &quot;Store&quot;<\/title>/);
  assert.ok(!html.includes('</script><b>headline'), 'script breakout must be escaped');
  assert.ok(html.includes('New ' + String.fromCharCode(92) + 'u003c/script>'), 'title is embedded as escaped JSON');
  // Other pages are themed too; admin is not.
  assert.match(await (await fetch(base + '/shop.html')).text(), /--walnut:#123456/);
  assert.match(await (await fetch(base + '/shop')).text(), /--walnut:#123456/);
  assert.ok(!(await (await fetch(base + '/admin')).text()).includes('site-theme'));
});

test('site: rejects unsafe or invalid values', async () => {
  const cookie = await adminCookie();
  const bad = (mutate) => { const s = structuredClone(DEFAULTS); mutate(s); return call('/api/admin/site', { method: 'PUT', cookie, body: s }); };
  assert.equal((await bad((s) => { s.hero.primaryLink = 'javascript:alert(1)'; })).status, 400);
  assert.equal((await bad((s) => { s.theme.colors.ink = 'red; background:url(x)'; })).status, 400);
  assert.equal((await bad((s) => { s.theme.fonts.body = 'Comic Sans'; })).status, 400);
  assert.equal((await bad((s) => { s.hero.image = '../../etc/passwd'; })).status, 400);
  assert.equal((await bad((s) => { s.sections = s.sections.slice(1); })).status, 400);
  assert.equal((await bad((s) => { s.authenticity.steps = []; })).status, 400);
  const r = await bad((s) => { s.faq.items.push({ q: 'New?', a: 'Yes.' }); s.sections.reverse(); s.sections[0].enabled = false; });
  assert.equal(r.status, 200);
  assert.equal(r.body.site.faq.items.length, DEFAULTS.faq.items.length + 1);
  assert.equal(r.body.site.sections[0].id, 'faq');
});

test('site: restore a previous version and reset to defaults', async () => {
  const cookie = await adminCookie();
  const { body } = await call('/api/admin/site', { cookie });
  const oldest = body.history[body.history.length - 1];
  const restored = await call('/api/admin/site/restore', { method: 'POST', cookie, body: { id: oldest.id } });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.site.theme.colors.walnut, DEFAULTS.theme.colors.walnut);
  const reset = await call('/api/admin/site/reset', { method: 'POST', cookie });
  assert.deepEqual(reset.body.site, DEFAULTS);
});

test('product media: photos and videos are checked, saved, listed and served', async () => {
  const cookie = await adminCookie();
  const upload = (body, type) => fetch(base + '/api/admin/media', { method: 'POST', headers: { 'Content-Type': type, Cookie: cookie }, body });
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const mp4 = Buffer.concat([Buffer.from('00000018', 'hex'), Buffer.from('ftypisom'), Buffer.alloc(32)]);

  const photo = await (await upload(png, 'image/png')).json();
  assert.equal(photo.type, 'image');
  assert.match(photo.url, /^\/uploads\/[\w-]+\.png$/);
  assert.equal(photo.storage, 'local');
  const video = await (await upload(mp4, 'video/mp4')).json();
  assert.equal(video.type, 'video');
  assert.equal(video.mime, 'video/mp4');
  assert.equal((await fetch(base + video.url)).status, 200);

  assert.equal((await upload('<svg onload="alert(1)"/>', 'image/svg+xml')).status, 400);
  assert.equal((await upload(Buffer.from('not a video at all'), 'video/mp4')).status, 400);
  assert.equal((await fetch(base + '/api/admin/media', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png })).status, 401);

  // Attach both to a product; the store lists them, with the first photo as the card image.
  const saved = await call('/api/admin/products/AR-004', { method: 'PATCH', cookie, body: { media: [video, photo] } });
  assert.equal(saved.status, 200);
  const pub = (await call('/api/products/AR-004')).body;
  assert.deepEqual(pub.media.map((m) => m.type), ['video', 'image']);
  assert.equal(pub.image, photo.url);
  assert.equal((await call('/api/admin/products/AR-004', { method: 'PATCH', cookie, body: { media: [{ type: 'image', url: 'javascript:alert(1)' }] } })).status, 400);

  // Removing a photo from the product deletes its file.
  await call('/api/admin/products/AR-004', { method: 'PATCH', cookie, body: { media: [video] } });
  assert.equal((await fetch(base + photo.url)).status, 404);
  await call('/api/admin/products/AR-004', { method: 'PATCH', cookie, body: { media: [] } });
});

test('products: shipping details (SKU, HSN, weight, size) are validated and saved', async () => {
  const cookie = await adminCookie();
  const ok = await call('/api/admin/products/AR-005', { method: 'PATCH', cookie, body: { sku: 'RUD-5M-NP', hsnCode: '1404 90', weightGrams: '12.5', lengthCm: 6, breadthCm: 6, heightCm: '' } });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.sku, ok.body.hsnCode, ok.body.weightGrams, ok.body.lengthCm, ok.body.heightCm], ['RUD-5M-NP', '140490', 12.5, 6, null]);
  const dup = await call('/api/admin/products/AR-006', { method: 'PATCH', cookie, body: { sku: 'RUD-5M-NP' } });
  assert.equal(dup.body.fields.sku, 'Another product already uses this SKU.');
  const bad = await call('/api/admin/products/AR-006', { method: 'PATCH', cookie, body: { hsnCode: 'abc', weightGrams: -1 } });
  assert.deepEqual(Object.keys(bad.body.fields).sort(), ['hsnCode', 'weightGrams']);
  await call('/api/admin/products/AR-005', { method: 'PATCH', cookie, body: { sku: '' } }); // back to the product ID
  assert.equal((await db.products.get('AR-005')).sku, 'AR-005');
});

test('settings: admin edits the contact details; fees, coupons and limits are gone', async () => {
  assert.equal((await call('/api/admin/settings')).status, 401);
  const cookie = await adminCookie();
  const original = (await call('/api/admin/settings', { cookie })).body;
  assert.deepEqual(Object.keys(original).sort(), ['email', 'whatsappNumber']);

  const saved = await call('/api/admin/settings', { method: 'PUT', cookie, body: {
    whatsappNumber: '98765 43210', email: 'Shop@Example.com', shippingFee: 150, coupons: [{ code: 'OLD' }]
  } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { whatsappNumber: '919876543210', email: 'shop@example.com' }); // old keys dropped

  const pub = (await call('/api/config')).body;
  assert.equal(pub.whatsappNumber, '919876543210');
  for (const k of ['shippingFee', 'freeShippingOver', 'maxQtyPerItem', 'coupons']) assert.equal(pub[k], undefined, k);
  assert.equal((await db.settings.get('store')).email, 'shop@example.com');

  for (const [patch, field] of [[{ email: 'not-an-email' }, 'email'], [{ whatsappNumber: '123' }, 'whatsappNumber']]) {
    const r = await call('/api/admin/settings', { method: 'PUT', body: { ...original, ...patch }, cookie });
    assert.equal(r.status, 400, field);
    assert.equal(r.body.field, field);
  }
  assert.equal((await call('/api/admin/settings', { method: 'PUT', body: original, cookie })).status, 200);
  assert.equal(config.shop.email, original.email);
});

test('site: page text, menu labels and link targets are editable and validated', async () => {
  const cookie = await adminCookie();
  const site = structuredClone(DEFAULTS);
  site.pages.cart.title = 'Your basket';
  site.pages.checkout.onlineText = 'Pay online, {name}.';
  site.nav.bracelets = '';
  site.featured.link = 'shop.html?type=Mala';
  const r = await call('/api/admin/site', { method: 'PUT', body: site, cookie });
  assert.equal(r.status, 200);
  assert.equal(r.body.site.pages.cart.title, 'Your basket');
  assert.equal(r.body.site.nav.bracelets, '');
  const page = await (await fetch(base + '/cart.html')).text();
  assert.match(page, /"Your basket"/);
  assert.doesNotMatch(page, /window\.SHOP/);

  // The removed shipping amounts can't be put back into text, but old saved defaults are upgraded.
  const stale = structuredClone(site); stale.pages.cart.freeShippingNote = 'Free over {freeShippingOver}';
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: stale, cookie })).body.field, 'pages.cart.freeShippingNote');
  // Old default returns texts are upgraded: no returns or refunds for now.
  const withReturns = structuredClone(site);
  withReturns.trust = { items: [{ icon: 'return', title: '7-day returns', text: "If it isn't right, send it back" }] }; // removed section
  withReturns.sections = [{ id: 'trust', enabled: true }, ...withReturns.sections];
  withReturns.faq.title = 'Shipping & returns';
  withReturns.faq.items.splice(1, 0, { q: 'What is the return policy?', a: 'Unworn items can be returned within 7 days of delivery for a full refund.' });
  const upgraded = (await call('/api/admin/site', { method: 'PUT', body: withReturns, cookie })).body.site;
  assert.equal(upgraded.trust, undefined); // the trust banner is gone
  assert.deepEqual(upgraded.sections.map((x) => x.id).sort(), [...DEFAULTS.sections.map((x) => x.id)].sort());
  assert.equal(upgraded.faq.title, DEFAULTS.faq.title);
  assert.ok(!upgraded.faq.items.some((f) => /return/i.test(f.q)));
  // A saved copy of the old shipping/payment FAQ becomes the new Rudraksha FAQ.
  const oldFaq = structuredClone(site);
  oldFaq.faq.items = [{ q: 'How long does delivery take?', a: 'Soon.' }, { q: 'How do I pay?', a: 'Online.' }];
  oldFaq.footer.faqLabel = 'Shipping & returns';
  const newFaq = (await call('/api/admin/site', { method: 'PUT', body: oldFaq, cookie })).body.site;
  assert.deepEqual(newFaq.faq.items, DEFAULTS.faq.items);
  assert.equal(newFaq.footer.faqLabel, 'About Rudraksha');
  const old = structuredClone(site); old.announcement.text = 'Free shipping on orders over {freeShippingOver} · Every bead lab certified';
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: old, cookie })).body.site.announcement.text, DEFAULTS.announcement.text);

  const bad = structuredClone(site); bad.featured.link = 'javascript:alert(1)';
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: bad, cookie })).body.field, 'featured.link');
  const long = structuredClone(site); long.pages.shop.title = 'x'.repeat(200);
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: long, cookie })).body.field, 'pages.shop.title');
  await call('/api/admin/site/reset', { method: 'POST', cookie });
});

test('site: shop sort options can be shown, hidden, renamed and reordered', async () => {
  const cookie = await adminCookie();
  const site = structuredClone(DEFAULTS);
  const byId = (list, id) => list.find((o) => o.id === id);
  site.pages.shop.sort = [
    { id: 'newest', label: '  New arrivals ', enabled: true },
    { id: 'price-asc', label: 'Cheapest first', enabled: true },
    { id: 'featured', label: 'Featured', enabled: false },
    { id: 'bogus', label: 'Nope', enabled: true }
  ];
  const r = await call('/api/admin/site', { method: 'PUT', body: site, cookie });
  assert.equal(r.status, 200);
  const sort = r.body.site.pages.shop.sort;
  assert.deepEqual(sort.slice(0, 3).map((o) => o.id), ['newest', 'price-asc', 'featured']);
  assert.equal(sort[0].label, 'New arrivals');
  assert.equal(byId(sort, 'bogus'), undefined);
  // Options left out are kept (with their defaults), so nothing is lost.
  assert.equal(sort.length, DEFAULTS.pages.shop.sort.length);
  assert.equal(byId(sort, 'name').enabled, true);
  assert.match(await (await fetch(base + '/shop.html')).text(), /"New arrivals"/);
  assert.equal(typeof (await call('/api/products')).body[0].createdAt, 'string');

  const none = structuredClone(site); none.pages.shop.sort = DEFAULTS.pages.shop.sort.map((o) => ({ ...o, enabled: false }));
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: none, cookie })).body.field, 'pages.shop.sort');
  const blank = structuredClone(site); blank.pages.shop.sort = [{ id: 'name', label: '  ', enabled: true }];
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: blank, cookie })).body.field, 'pages.shop.sort.0.label');
  await call('/api/admin/site/reset', { method: 'POST', cookie });
});

test('site: shop filters can be hidden, renamed and reordered; old logo setting moves to the new logo', async () => {
  const cookie = await adminCookie();
  const site = structuredClone(DEFAULTS);
  site.brand.logo = 'assets/logo.svg';
  site.pages.shop.filters = [{ id: 'price', label: 'Budget', enabled: true }, { id: 'search', label: 'Find', enabled: false }];
  const r = await call('/api/admin/site', { method: 'PUT', body: site, cookie });
  assert.equal(r.status, 200);
  const filters = r.body.site.pages.shop.filters;
  assert.deepEqual(filters.map((f) => f.id), ['price', 'search', 'type', 'origin', 'rarity']);
  assert.equal(filters[0].label, 'Budget');
  assert.equal(filters[1].enabled, false);
  assert.equal(r.body.site.brand.logo, 'assets/logo.png');

  // Every filter may be switched off (the products then use the full width).
  const none = structuredClone(site); none.pages.shop.filters = DEFAULTS.pages.shop.filters.map((f) => ({ ...f, enabled: false }));
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: none, cookie })).status, 200);
  const blank = structuredClone(site); blank.pages.shop.filters = [{ id: 'type', label: '', enabled: true }];
  assert.equal((await call('/api/admin/site', { method: 'PUT', body: blank, cookie })).body.field, 'pages.shop.filters.0.label');
  assert.equal((await fetch(base + '/assets/logo.png')).status, 200);
  await call('/api/admin/site/reset', { method: 'POST', cookie });
});

// ---------- Accounts ----------
const signupCall = (body, c = call) => c('/api/auth/signup', { method: 'POST', body });
const order = (body, cookie, c = call) => c('/api/orders', { method: 'POST', cookie, body: { items: [{ id: 'AR-003', qty: 1 }], ...body } });

test('accounts: sign up with phone + password, sign in, sign out', async () => {
  const bad = await signupCall({ name: 'R', phone: '123', password: 'short' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.fields).sort(), ['name', 'password', 'phone']);

  const up = await signupCall({ name: 'Ravi Kumar', phone: '+91 91234 56789', password: 'ravi-pass-123' });
  assert.equal(up.status, 201);
  assert.deepEqual(up.body.user, { id: up.body.user.id, name: 'Ravi Kumar', phone: '9123456789', email: '', role: 'user' });
  assert.match(up.headers.get('set-cookie'), /HttpOnly/i);
  assert.equal((await call('/api/auth/me', { cookie: cookieOf(up) })).body.user.phone, '9123456789');

  // The same number can't register twice, and the stored password is hashed.
  assert.equal((await signupCall({ name: 'Other', phone: '9123456789', password: 'another-pass' })).status, 409);
  const stored = await db.users.byPhone('9123456789');
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.ok(!JSON.stringify(stored).includes('ravi-pass-123'));

  assert.equal((await call('/api/auth/login', { method: 'POST', body: { phone: '9123456789', password: 'wrong-pass' } })).status, 401);
  const login = await call('/api/auth/login', { method: 'POST', body: { phone: '09123456789', password: 'ravi-pass-123' } });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'user');

  const out = await call('/api/auth/logout', { method: 'POST', cookie: cookieOf(login) });
  assert.match(out.headers.get('set-cookie'), /adr_session=;/);
  assert.equal((await call('/api/auth/me')).body.user, null);
  // A forged cookie is rejected.
  assert.equal((await call('/api/auth/me', { cookie: `adr_session=${up.body.user.id}.9999999999999.forged` })).body.user, null);
});

test('guest checkout: the account made from the phone number can be taken over later, without revealing guest orders', async () => {
  const guest = { ...customer, name: 'Meera Shah', phone: '9811100011', email: 'meera@example.com' };
  const first = await order({ customer: guest });
  assert.equal(first.status, 201);
  assert.equal(first.body.account, 'created-guest');
  assert.equal(first.headers.get('set-cookie'), null); // no password, so not signed in
  // Nobody can sign in to an account without a password.
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { phone: guest.phone, password: '' } })).status, 401);

  // A second guest order with the same number joins the same account.
  const second = await order({ customer: guest });
  assert.equal(second.body.account, 'existing');
  const account = await db.users.byPhone(guest.phone);
  assert.equal((await db.orders.listByUser(account.id)).length, 2);

  // Signing up with that number sets the password; the earlier guest orders stay private to their links.
  const claimed = await signupCall({ name: 'Meera Shah', phone: guest.phone, password: 'meera-pass-1' });
  assert.equal(claimed.status, 201);
  assert.equal(claimed.body.user.id, account.id);
  const cookie = cookieOf(claimed);
  assert.deepEqual((await call('/api/account/orders', { cookie })).body, []);
  assert.equal((await call(`/api/orders/${first.body.id}`, { cookie })).status, 404);
  assert.equal((await call(`/api/orders/${first.body.id}?token=${first.body.token}`)).status, 200);

  // Orders placed while signed in show in the account, and open without the token.
  const mine = await order({ customer: guest }, cookie);
  assert.equal(mine.body.account, 'signed-in');
  const list = (await call('/api/account/orders', { cookie })).body;
  assert.deepEqual(list.map((o) => o.id), [mine.body.id]);
  assert.equal(list[0].token, mine.body.token);
  assert.equal((await call(`/api/orders/${mine.body.id}`, { cookie })).status, 200);

  // A guest order with the number of an account that has a password is grouped under it,
  // but doesn't show in it (the guest may not be the owner).
  const stranger = await order({ customer: guest });
  assert.equal(stranger.body.account, 'existing');
  assert.equal((await db.orders.get(stranger.body.id)).userId, account.id);
  assert.ok(!(await call('/api/account/orders', { cookie })).body.some((o) => o.id === stranger.body.id));
});

test('guest checkout with a password creates the account and signs the customer in', async () => {
  const guest = { ...customer, name: 'Arjun Rao', phone: '9822200022', email: 'arjun@example.com' };
  const short = await order({ customer: guest, password: 'short' });
  assert.equal(short.status, 400);
  assert.ok(short.body.fields.password);
  assert.equal(await db.users.byPhone(guest.phone), null);

  const placed = await order({ customer: guest, password: 'arjun-pass-1' });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.account, 'created');
  const cookie = cookieOf(placed);
  assert.equal((await call('/api/auth/me', { cookie })).body.user.email, 'arjun@example.com');
  assert.deepEqual((await call('/api/account/orders', { cookie })).body.map((o) => o.id), [placed.body.id]);
  // The password then works for signing in.
  assert.equal((await call('/api/auth/login', { method: 'POST', body: { phone: guest.phone, password: 'arjun-pass-1' } })).status, 200);
});

test('accounts: only the one admin account can use the admin API', async () => {
  const cust = cookieOf(await call('/api/auth/login', { method: 'POST', body: { phone: '9123456789', password: 'ravi-pass-123' } }));
  assert.equal((await call('/api/admin/orders', { cookie: cust })).status, 403);
  const me = (await call('/api/admin/me', { cookie: cust })).body;
  assert.deepEqual([me.admin, me.signedIn], [false, true]);
  // Nobody can sign up with the admin's phone number, and orders with it aren't attached to the admin.
  assert.equal((await signupCall({ name: 'Fake', phone: '9000000001', password: 'fake-admin-1' })).status, 409);
  const adminPhoneOrder = await order({ customer: { ...customer, phone: '9000000001' } });
  assert.equal(adminPhoneOrder.body.account, 'none');
  assert.equal((await db.orders.get(adminPhoneOrder.body.id)).userId, null);

  const cookie = cookieOf(await adminLogin());
  assert.equal((await call('/api/admin/me', { cookie })).body.admin, true);
  const users = (await call('/api/admin/users', { cookie })).body;
  assert.equal(users.filter((u) => u.role === 'admin').length, 1);
  assert.ok(users.every((u) => u.passwordHash === undefined));
  const meera = users.find((u) => u.phone === '9811100011');
  assert.deepEqual([meera.hasPassword, meera.orders, meera.email], [true, 4, 'meera@example.com']);
  assert.equal(users.find((u) => u.phone === '9876543210').hasPassword, false);
  assert.deepEqual((await call('/api/admin/groups', { cookie })).body.map((g) => g.name), ['admin', 'user']);

  // Changing ADMIN_PHONE moves admin rights: the old admin becomes a normal user.
  config.admin.phone = '9123456789'; config.admin.password = 'new-admin-pass';
  await ensureAdmin(db);
  assert.deepEqual((await db.users.list()).filter((u) => u.role === 'admin').map((u) => u.phone), ['9123456789']);
  assert.equal((await call('/api/admin/orders', { cookie })).status, 403); // the old admin's session
  config.admin.phone = '9000000001'; config.admin.password = 'test-password';
  await ensureAdmin(db);
});

test('shiprocket: ship an order, retry safely, track it by webhook and cancel', async () => {
  const { createShiprocket, orderPayload } = await import('../backend/shiprocket.js');
  // A fake Shiprocket API: records each call and fails the courier step once.
  const calls = [];
  let failAwbOnce = true;
  const fakeFetch = async (url, opts = {}) => {
    const p = url.replace('https://apiv2.shiprocket.in/v1/external', '');
    calls.push(p);
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (p === '/auth/login') return reply(200, { token: 'tok' });
    assert.equal(opts.headers.Authorization, 'Bearer tok');
    if (p === '/orders/create/adhoc') return reply(200, { order_id: 111, shipment_id: 222, status: 'NEW' });
    if (p === '/courier/assign/awb') {
      if (failAwbOnce) { failAwbOnce = false; return reply(400, { message: 'Insufficient wallet balance' }); }
      return reply(200, { awb_assign_status: 1, response: { data: { awb_code: 'AWB999', courier_company_id: 10, courier_name: 'Delhivery' } } });
    }
    if (p === '/courier/generate/pickup') return reply(200, { pickup_status: 1, response: {} });
    if (p === '/courier/generate/label') return reply(200, { label_created: 1, label_url: 'https://example.com/label.pdf' });
    if (p === '/courier/track/awb/AWB999') return reply(200, { tracking_data: { shipment_track: [{ current_status: 'IN TRANSIT' }] } });
    if (p === '/orders/cancel') return reply(200, {});
    return reply(404, { message: 'unexpected ' + p });
  };
  const sr = createShiprocket({ fetchFn: fakeFetch, settings: { enabled: true, email: 'e', password: 'p', pickupLocation: 'Primary' } });
  const app2 = createApp(db, siteStore, undefined, undefined, sr).listen(0);
  const base2 = `http://127.0.0.1:${app2.address().port}`;
  const call2 = async (p, { method = 'GET', body, cookie, headers = {} } = {}) => {
    const res = await fetch(base2 + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  };
  try {
    const placeOrder = () => call2('/api/orders', { method: 'POST', body: { items: [{ id: 'AR-003', qty: 1 }], customer } });
    const admin = cookieOf(await call2('/api/auth/login', { method: 'POST', body: { phone: '9000000001', password: 'test-password' } }));
    const markPaid = (orderId) => call2(`/api/admin/orders/${orderId}`, { method: 'PATCH', cookie: admin, body: { status: 'confirmed', paymentStatus: 'paid' } });

    const placed = await placeOrder();
    const id = placed.body.id;
    // Unpaid orders can't be shipped.
    assert.equal((await call2(`/api/admin/orders/${id}/ship`, { method: 'POST', cookie: admin })).status, 400);
    await markPaid(id);

    // The payload's amounts add up to the order total; orders are always prepaid.
    const p = orderPayload(await db.orders.get(id), 'Primary');
    assert.equal(p.payment_method, 'Prepaid');
    assert.equal(p.sub_total + p.shipping_charges - p.total_discount, placed.body.total);
    assert.equal(p.billing_customer_name, 'Asha'); assert.equal(p.billing_last_name, 'Verma');

    assert.equal((await call2(`/api/admin/orders/${id}/ship`, { method: 'POST' })).status, 401);
    // First try: the order is created on Shiprocket but no courier is assigned; that progress is kept.
    const first = await call2(`/api/admin/orders/${id}/ship`, { method: 'POST', cookie: admin });
    assert.equal(first.status, 502);
    assert.match(first.body.error, /wallet balance/);
    assert.equal(first.body.order.shipment.shipmentId, '222');
    assert.equal(first.body.order.shipment.awb, null);
    // Retry skips creating the order again.
    const second = await call2(`/api/admin/orders/${id}/ship`, { method: 'POST', cookie: admin });
    assert.equal(second.status, 200);
    assert.equal(calls.filter((c) => c === '/orders/create/adhoc').length, 1);
    assert.equal(second.body.shipment.awb, 'AWB999');
    assert.equal(second.body.shipment.courierName, 'Delhivery');
    assert.equal(second.body.shipment.labelUrl, 'https://example.com/label.pdf');
    assert.equal(second.body.shipment.trackingUrl, 'https://shiprocket.co/tracking/AWB999');
    assert.ok(second.body.shipment.pickupScheduledAt);
    assert.match(second.body.history.at(-1).note, /AWB AWB999/);

    // Refresh status from Shiprocket: in transit → shipped.
    const tracked = await call2(`/api/admin/orders/${id}/track`, { method: 'POST', cookie: admin });
    assert.equal(tracked.body.status, 'shipped');

    // Webhook: needs the shared token; DELIVERED marks the order delivered.
    config.shiprocket.webhookToken = 'hook-secret';
    const hook = { order_id: id, awb: 'AWB999', current_status: 'DELIVERED' };
    assert.equal((await call2('/api/delivery-updates', { method: 'POST', body: hook })).status, 401);
    assert.equal((await call2('/api/delivery-updates', { method: 'POST', body: hook, headers: { 'x-api-key': 'hook-secret' } })).status, 200);
    const done = await db.orders.get(id);
    assert.equal(done.status, 'delivered');
    assert.ok(done.shipment.deliveredAt);

    // The customer sees tracking on their order page.
    const pub = await call2(`/api/orders/${id}?token=${placed.body.token}`);
    assert.deepEqual(pub.body.tracking, { awb: 'AWB999', courier: 'Delhivery', status: 'DELIVERED', url: 'https://shiprocket.co/tracking/AWB999' });

    // Cancelling a shipped order cancels it on Shiprocket.
    const other = await placeOrder();
    await markPaid(other.body.id);
    await call2(`/api/admin/orders/${other.body.id}/ship`, { method: 'POST', cookie: admin });
    const cancelled = await call2(`/api/admin/orders/${other.body.id}`, { method: 'PATCH', cookie: admin, body: { status: 'cancelled' } });
    assert.ok(calls.includes('/orders/cancel'));
    assert.equal(cancelled.body.shipment.status, 'CANCELED');
    assert.match(cancelled.body.history.at(-1).note, /Shiprocket order cancelled/);
  } finally {
    config.shiprocket.webhookToken = '';
    app2.close();
  }
});

test('admin limits (default): only products, orders, colours and fonts can be changed', async () => {
  config.admin.editsContent = false;
  try {
    const cookie = await adminCookie();
    assert.equal((await call('/api/admin/me', { cookie })).body.editsContent, false);
    const state = (await call('/api/admin/site', { cookie })).body;
    assert.equal(state.editsContent, false);

    // Colours and fonts are saved; any text sent along with them is ignored.
    const next = structuredClone(state.site);
    next.theme.colors.walnut = '#123456';
    next.theme.fonts.heading = state.options.headingFonts.find((f) => f !== state.site.theme.fonts.heading);
    next.hero.title = 'Changed by the admin';
    const r = await call('/api/admin/site', { method: 'PUT', body: next, cookie });
    assert.equal(r.status, 200);
    assert.equal(r.body.site.theme.colors.walnut, '#123456');
    assert.equal(r.body.site.theme.fonts.heading, next.theme.fonts.heading);
    assert.equal(r.body.site.hero.title, state.site.hero.title);
    // Bad colours are still refused.
    const bad = structuredClone(next); bad.theme.colors.ink = 'red; background:url(x)';
    assert.equal((await call('/api/admin/site', { method: 'PUT', body: bad, cookie })).status, 400);

    // Settings, version history and reset are off.
    assert.equal((await call('/api/admin/settings', { cookie })).status, 403);
    assert.equal((await call('/api/admin/settings', { method: 'PUT', body: { email: 'x@y.com' }, cookie })).status, 403);
    assert.equal((await call('/api/admin/site/reset', { method: 'POST', cookie })).status, 403);
    assert.equal((await call('/api/admin/site/restore', { method: 'POST', body: { id: 'x' }, cookie })).status, 403);

    // Products can still be added.
    assert.equal((await call('/api/admin/products', { cookie })).status, 200);
    assert.equal((await call('/api/admin/users', { cookie })).status, 200);
    assert.equal((await call('/api/admin/orders', { cookie })).status, 200);
  } finally {
    config.admin.editsContent = true;
    await call('/api/admin/site', { method: 'PUT', body: structuredClone(DEFAULTS), cookie: await adminCookie() });
  }
});
