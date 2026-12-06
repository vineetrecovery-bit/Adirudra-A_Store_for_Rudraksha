# Adirudra store

An e-commerce store for Adirudra Rudraksha, built with **Node.js + Express**. The storefront uses the colour palette and fonts from the Adirudra catalogue.

> **Payment part to be integrated.** Online payment (Razorpay) is commented out for now. Checkout stops once the order is placed: it is saved as `pending` / `unpaid`, and the admin collects payment and marks it paid by hand. Every place to restore is marked with a `Payment part to be integrated` comment (`backend/app.js`, `backend/config.js`, `backend/razorpay.js`, `frontend/checkout.html`, `frontend/js/checkout.js`, `frontend/js/store.js`, `frontend/order.html`, `frontend/js/admin-site.js`). The Razorpay notes below describe that code once it is turned back on; `POST /api/orders/:id/pay` doesn't exist until then.

> **Admin editing is limited for now.** The admin can add and edit products, see and update orders and customers, and change the website's **colours and fonts** (Admin → Colours & fonts). The Settings tab and editing of the website's text, images, sections and version history are switched off, and the server refuses them. Set `ADMIN_EDITS_CONTENT=true` in `.env` to bring them back; the Settings and Website sections below describe them for that case.

## Quick start

Needs Node.js 22.9 or newer.

```sh
npm install
cp .env.example .env      # then set ADMIN_PHONE + ADMIN_PASSWORD (and Razorpay keys if you have them)
npm start                 # or: npm run dev   (restarts on file changes)
```

- Store: http://localhost:3000
- Admin: http://localhost:3000/admin
- Tests: `npm test`

## How it works

```
server.js              Entry point (loads backend/server.js; kept at the root for Hostinger)

frontend/              Storefront + admin panel (HTML/CSS/JS, no build step)

backend/               Express server and business logic
  server.js            Loads the data, starts the HTTP server
  app.js               API routes + serves the frontend
  config.js            Settings from .env
  pricing.js           Cart pricing: discounts, shipping (server is the source of truth)
  validate.js          Customer + product validation
  razorpay.js          Razorpay order creation + signature verification
  shiprocket.js        Shiprocket: create shipment, assign courier (AWB), pickup, label, tracking
  settings.js          Store settings edited in the admin (contact details)
  site.js              Website theme + content, validation, version history
  uploads.js           Product photo/video upload checks
  auth.js              Accounts: admin + customer groups, phone/password sign-in, checkout accounts, sessions, rate limits

database/              All storage
  index.js             What the backend imports; picks MySQL or JSON files
  shapes.js            The shape of a group, user, product and order record
  mysql/schema.sql     The 5 MySQL tables (created automatically on start)
  mysql/db.js          MySQL / MariaDB driver
  mysql/import-json.js One-time copy of JSON data into MySQL (npm run db:import)
  json/db.js           JSON-file driver (same tables, for your computer and tests)
  media/               Product photos/videos: local disk now, Cloudflare R2 later (r2.js)
  documents.js         Store settings, website content, version history (JSON files)
  seed-products.json   Starting catalogue, loaded into an empty products table
  data/                Live data (not in git): JSON files, local product media
test/                  API and pricing tests (node:test)
```

## Database

Five MySQL tables (see `database/mysql/schema.sql`), created automatically when the server starts. **All times are Indian Standard Time (IST, UTC+05:30)**, both in MySQL (what phpMyAdmin shows) and in the app, and order IDs carry the Indian date.

| Table | Holds |
|---|---|
| `user_groups` | `admin` (one account) and `user` (customers) |
| `users` | Name, unique mobile number, email, group, password hash (empty for accounts made at checkout until a password is set) |
| `products` | Catalogue, the list of photos/videos (`media`), and shipping details: SKU, HSN code, weight (g), packed size (cm) |
| `orders` | Everything about an order: the customer account (and whether it was placed as a guest), customer name/phone/email, billing and shipping address, items (with SKU, HSN, weight), amounts, payment, parcel weight and size, and the Shiprocket shipment (order/shipment ID, AWB, courier, status, tracking and label links) |
| `settings` | One JSON value per key: `store` (contact details from Admin → Settings), `site` (website theme and text), `site_history` (last 15 published versions) |

**Set it up on Hostinger:** hPanel → Databases → MySQL Databases → create a database and user. Then set `DB_HOST=localhost`, `DB_NAME`, `DB_USER` and `DB_PASSWORD` in the Node.js app's environment variables and restart. Copy existing JSON data in once with `npm run db:import` (safe to re-run).

Without `DB_HOST`, the same tables are kept as JSON files in the data folder, which is handy for local work. Tests run on JSON files; set `TEST_DB_HOST`, `TEST_DB_NAME`, `TEST_DB_USER` and `TEST_DB_PASSWORD` to run them against an empty MySQL database instead.

Locally uploaded product media stays in the data folder (`<data folder>/uploads`). Set `DATA_DIR` to a folder outside the project so redeploys can't remove it.

**Images and videos:** website images (logo, hero background) are part of the code in `frontend/assets/`. Product photos and videos are uploaded from Admin → Products and saved by the media store: the server's disk (`<data folder>/uploads`) for now, Cloudflare R2 once `database/media/r2.js` is written and the `R2_*` settings are filled in. Products only store each file's URL.

### Accounts and user groups
There are two groups, and everyone signs in with **mobile number + password** (customers at `/login`, the admin at `/admin` or `/login`):
- **Admin:** exactly one account, created from `ADMIN_PHONE` and `ADMIN_PASSWORD` in `.env` when the server starts. Only this account can open `/admin`. Changing `ADMIN_PHONE` moves admin rights to that number, and the old admin becomes a normal customer. Changing `ADMIN_PASSWORD` signs the admin out everywhere. Nobody can sign up with the admin's number.
- **Customers:** an account is made in one of two ways:
  - **Sign-up** on the website (name, mobile number, password of 8+ characters).
  - **Automatically at checkout.** Guests must enter their mobile number and email; the account is keyed by the mobile number. Checkout has an optional **Create a password** box: with a password the customer is signed in straight away; without one the account has no password and nobody can sign in to it until the customer signs up later with the same number, which sets the password.

  **My account** (`/account`) shows the customer's orders, and the **wishlist** (`/wishlist`) needs a signed-in account.

**Which orders show in an account:** orders placed while signed in, or while setting the password at checkout. Orders placed as a guest are grouped under the account for the admin (Customers tab), but don't show in the account: anyone can type any phone number at checkout, or take over a password-less account by signing up with its number, so guest orders stay private to their order link (kept in the browser that placed them).

Passwords are stored as salted scrypt hashes in the `users` table. Sessions are signed httpOnly cookies (30 days for customers, 12 hours for the admin). Sign-in and sign-up are rate-limited.

### Customer flow
There is no inventory: products don't have stock counts and never sell out. Each product can be ordered up to the **max quantity per product** set in Admin → Settings.
1. Products load from `GET /api/products`. Anyone can add them to the cart, signed in or not; the cart (IDs + quantities only) is kept in the browser.
2. The cart and checkout call `POST /api/quote`, so every price, discount and shipping fee is computed on the server.
3. At checkout the customer enters contact details (mobile number and email are required) and a delivery address; signed-in customers have them filled in. `POST /api/orders` validates them, re-prices the cart, finds or creates the customer account (see above) and saves the order. It returns an order ID and a private token; the confirmation page uses the token to show the order.
4. Payment is online only (Razorpay: UPI, cards, netbanking, wallets). Razorpay Checkout opens straight after the order is saved, and the server verifies the payment signature before marking the order paid and confirmed. If the customer closes the payment window, the order page shows a "Pay now" button. Without Razorpay keys, the order is saved as unpaid and the page says a payment link will follow; send it yourself, then mark the order paid in the admin.

### Admin (`/admin`)
Sign in with the admin account's mobile number and password.
- **Customers:** every account with its mobile number, email, join date and number of orders. Accounts made at checkout without a password are marked **(guest)**.
- **Orders:** search, filter by status, totals at a glance, full order details, change status or payment status, and add notes such as tracking numbers. Cancelling an order also cancels it on Shiprocket if it was sent there.
- **Shipping (Shiprocket):** open a confirmed, paid order and press **Ship with Shiprocket**. It creates the order in Shiprocket, assigns the recommended courier (AWB), books a pickup and makes the label (**Print label**). If a step fails (for example a low Shiprocket wallet), press the button again; finished steps are skipped. The customer sees the courier, AWB and a tracking link on their order page. Courier updates arrive by webhook (see Configuration) and move the order to Shipped and Delivered; **Refresh status** checks Shiprocket by hand.
- **Settings:** WhatsApp number and store email. Changes show on the website immediately, no restart needed. They're saved in the `settings` table (key `store`); the `.env` values are only the starting defaults.
- **Products:** add, edit or delete products. Price, featured and visibility can be edited directly in the table. Each product can have up to 12 photos and videos (upload or https:// link; reorder them, the first photo is the card image) and shipping details (SKU, HSN, weight, packed size). A product that appears in past orders is hidden instead of deleted.

### Website editor (`/admin` → Website)
Edit the storefront's look and content with a live preview, then press **Publish**:
- **Colours & fonts:** 10 base colours (all other shades are blended from these), 5 ready-made palettes, heading and body fonts from a curated Google Fonts list, and corner rounding. A readability check warns when text colours are too hard to read.
- **Content:** brand name and logo, an announcement bar, the header menu labels, the hero banner (text, links, background image), the category, featured, authenticity and FAQ sections (add, remove and reorder items, and where their links go), the footer (text, column headings and link labels), and the SEO title and description.
- **Other pages:** the text on the shop, product, cart, checkout, order-confirmation and 404 pages. On the shop page you can also choose which **sort options** customers see (featured, newest, price, mukhi, rarity, name A–Z / Z–A), rename them and reorder them; the first one ticked is the default sort. The **filters** in the shop's side column (search, type, origin, rarity, price) can be shown or hidden, renamed and reordered the same way; untick them all and the products use the full width. Hidden filters still work in links such as the Malas menu item. Leave a menu or footer link label empty to hide that link.
- **Placeholders in text:** order-page text can use `{name}`, `{email}`, `{phone}` and `{total}`.
- **Layout:** show, hide or reorder the homepage sections.
- **Images:** the logo and hero background are files in `frontend/assets/` (kept with the code). The brand logo is `assets/logo.png` (the AR + trident mark, transparent background), with `favicon.png`, `apple-touch-icon.png`, `logo-full.png` (mark + ADIRUDRA wordmark) and the original artwork `logo-source.jpg` alongside. Add a file there and enter its path, e.g. `assets/hero-new.jpg`, or use an https:// link.
- **Safety:** every value is checked on the server (colours, allowed fonts, safe links only, image paths). The last 15 published versions are kept under **Version history**, and **Reset** returns to the original design.

How it works: the website lives in the `settings` table under `site`, and the version history under `site_history` (defaults in `backend/site.js`). The server injects the theme and content into each page before sending it, so there's no flash of the old design. `frontend/js/site.js` fills in text marked with `data-site="…"`. The admin page itself is never themed, so a bad colour choice can't lock you out.

## API

| Method | Path | |
|---|---|---|
| GET | `/api/config` | Public store settings |
| GET | `/api/products`, `/api/products/:id` | Visible products |
| POST | `/api/quote` | `{items}` → priced cart |
| POST | `/api/auth/signup`, `/api/auth/login`, `/api/auth/logout` | Customer and admin accounts (phone + password) |
| GET | `/api/auth/me` | The signed-in account, or `null` |
| GET | `/api/account/orders` | The signed-in customer's orders |
| POST | `/api/orders` | Place an order, signed in or as a guest (`{items, customer, password?}`) |
| GET | `/api/orders/:id?token=` | Customer's order |
| POST | `/api/orders/:id/pay` | Verify Razorpay payment |
| GET | `/api/admin/me` | Whether the signed-in account is the admin |
| GET | `/api/admin/users`, `/api/admin/groups` | Customer accounts, user groups |
| GET/PATCH | `/api/admin/orders[/:id]` | Manage orders |
| POST | `/api/admin/orders/:id/ship`, `/api/admin/orders/:id/track` | Send to Shiprocket, refresh courier status |
| POST | `/api/delivery-updates` | Shiprocket tracking webhook (needs the `x-api-key` token) |
| GET/POST/PATCH/DELETE | `/api/admin/products[/:id]` | Manage products |
| GET/PUT | `/api/admin/settings` | Store settings (contact details) |
| GET/PUT | `/api/admin/site` | Website settings |
| POST | `/api/admin/site/restore`, `/api/admin/site/reset` | Version history |
| POST | `/api/admin/media` | Upload a product photo or video (raw body) → media item |

## Configuration

The admin account (phone + password), session secret and Razorpay keys are set in `.env` (see `.env.example`). The WhatsApp number and store email can be set there and in `backend/config.js` as starting defaults, but once you save **Admin → Settings**, the values in the `settings` table are used instead.

**Shiprocket:** in Shiprocket → Settings → API, create an API user (a different email from your own login) and put it in `.env` as `SHIPROCKET_EMAIL` and `SHIPROCKET_PASSWORD` (single-quote values containing `$`, `&` or `!`). Set `SHIPROCKET_PICKUP_LOCATION` to the pickup address name exactly as in Settings → Pickup Addresses. For automatic tracking, set `SHIPROCKET_WEBHOOK_TOKEN` to a long random string, then in Shiprocket → Settings → API → Webhooks add the URL `https://<your-domain>/api/delivery-updates` with that same token. (Shiprocket rejects webhook URLs containing the word "shiprocket", hence the path.)

## Before going live

- Use **Razorpay live keys** and set `NODE_ENV=production`. Run the site behind HTTPS (for example nginx or Caddy, or a host like Render or Railway).
- Set `ADMIN_PHONE`, a **strong `ADMIN_PASSWORD`** and a fixed `SESSION_SECRET` (without it, everyone is signed out whenever the server restarts).
- **Back up the `database/data/` folder** (or set `DATA_DIR` to a folder outside the project, so redeploys never touch it). It holds products, orders, store and website settings, and uploaded images.
  JSON files suit a single server with modest traffic. For more traffic, replace the modules in `database/` with SQLite or Postgres versions; the backend only uses their small interface.
- Set up a **Razorpay webhook** (`payment.captured`) as a backup to the browser callback.
- Add **order emails** (for example with Nodemailer or Resend) to notify you and the customer.
- Orders are saved before payment, so abandoned payments leave "Pending / Unpaid" orders. Cancel stale ones from the admin panel.
