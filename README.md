# Coffee Shop

A small café storefront and order-taking backend for Church Street, Bengaluru — menu, cart, pickup or delivery, accounts, order tracking and a staff board. No frameworks and no build step: one Node HTTP server and plain ES modules.

![Node](https://img.shields.io/badge/node-%E2%89%A524-brightgreen) ![Dependencies](https://img.shields.io/badge/dependencies-none-brightgreen) ![Tests](https://img.shields.io/badge/tests-21%20passing-brightgreen)

## What it does

- **Menu** — 22 items across espresso, cold, tea, pastry, cakes and food, with size, milk and extra-shot options priced per choice.
- **Ordering** — cart with quantities, pickup or delivery, time slots, notes and delivery instructions.
- **Server-side pricing** — the browser sends only item ids, quantities and option ids; every price, the 5% GST and the delivery fee are computed on the server, so a tampered request cannot change the total.
- **Accounts** — email + password signup and sign-in with `scrypt` hashing, signed HTTP-only session cookies, and per-user order history.
- **Tracking** — each order has a pickup or delivery status flow; signed-in customers follow their own orders on a tracking page.
- **Staff board** — key-protected list of every order and one-click status changes, no rebuild needed.
- **Payments** — Razorpay checkout is wired end to end, and stays inert until you supply keys. "Pay later" always works.
- **Hardening** — per-IP rate limits on orders, payments and auth, a strict CSP and other security headers, body-size caps, same-origin enforcement on writes, and serialised order writes so concurrent orders cannot clobber each other.

## Requirements

Node 24+ (it uses `import.meta.main`) or Bun. There are no dependencies to install.

## Run it

```bash
node server.mjs
```

Then open http://localhost:4321.

| Page | What it is |
|---|---|
| `/` | Storefront, menu and cart |
| `/track.html` | Signed-in customers tracking their own orders |
| `/orders.html` | Staff board — asks for the staff key |

On first run the server prints the staff key. Set `ADMIN_KEY` to change it.

## Configuration

Everything is optional; the app runs with no environment at all.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4321` | Port to listen on |
| `HOST` | `127.0.0.1` | Bind address |
| `ADMIN_KEY` | `0411` | Key required for the staff board and order updates |
| `SESSION_SECRET` | generated | Session signing secret. Without it, a random one is created at `data/session.key` and reused |
| `RAZORPAY_KEY_ID` | empty | Enables online payment when both keys are set |
| `RAZORPAY_KEY_SECRET` | empty | Razorpay secret, used to verify payment signatures |
| `NODE_ENV` | — | Set to `production` to mark the session cookie `Secure` |

Changing the default `ADMIN_KEY` is the first thing to do before putting this on a network.

## API

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/menu` | Menu plus whether online payment is enabled |
| `POST` | `/api/auth/signup` | Name, email, password → session cookie |
| `POST` | `/api/auth/login` | Email, password → session cookie |
| `POST` | `/api/auth/logout` | Clears the cookie |
| `GET` | `/api/auth/me` | Current user, or `401` |
| `GET` | `/api/orders/mine` | Signed-in user's orders and status flow |
| `POST` | `/api/orders` | Places an order; rate limited per IP |
| `GET` | `/api/orders` | Staff only (`x-admin-key` header) |
| `PATCH` | `/api/orders/:id` | Staff only; moves the order along its status flow |
| `POST` | `/api/orders/:id/paid` | Verifies a Razorpay signature and marks the order paid |

Amounts are integers in paise, so `19000` is ₹190.00.

## Tests

```bash
node --test test/order.test.mjs
```

21 tests cover pricing and option handling, cart limits, input validation, delivery fees and tax rounding, password hashing, session token tampering and expiry, and Razorpay signature verification. They import the exported helpers from `server.mjs`, and no port is opened while testing.

## Data

Orders and accounts are appended as JSONL to `data/`, which is gitignored along with `session.key`. Nothing in the repo holds customer data or secrets. Writes are serialised through a single queue so a status change and a new order can never overwrite one another.
