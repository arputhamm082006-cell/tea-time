import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const dataDir = path.join(root, 'data');
const ordersFile = path.join(dataDir, 'orders.jsonl');
const usersFile = path.join(dataDir, 'users.jsonl');

const menu = JSON.parse(await readFile(path.join(root, 'menu.json'), 'utf8'));
const itemsById = new Map(menu.items.map((item) => [item.id, item]));
const slotsById = new Map(menu.timeSlots.map((slot) => [slot.id, slot]));
const optionGroups = menu.options ?? {};
const adminKey = process.env.ADMIN_KEY?.trim() || '0411';

/**
 * Razorpay is wired but inert until the keys exist. Both come from the
 * environment so nothing secret is ever written into the repo.
 */
const razorpayKeyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
const razorpayReady = Boolean(razorpayKeyId && razorpayKeySecret);

const BODY_LIMIT = 32 * 1024;
const ORDER_LIMIT = 20;
const RATE_LIMIT = 20;
const AUTH_LIMIT = 8;
const SESSION_COOKIE = 'cs_session';
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const SESSION_SECURE = process.env.NODE_ENV === 'production' ? '; Secure' : '';

/** The order states a ticket can move through, in display order. */
export const STATUS_FLOW = {
  pickup: [
    { id: 'new', label: 'Received' },
    { id: 'preparing', label: 'Being made' },
    { id: 'ready', label: 'Ready for pickup' },
    { id: 'completed', label: 'Picked up' },
    { id: 'cancelled', label: 'Cancelled' }
  ],
  delivery: [
    { id: 'new', label: 'Received' },
    { id: 'preparing', label: 'Being made' },
    { id: 'out-for-delivery', label: 'On the way' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'cancelled', label: 'Cancelled' }
  ]
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://checkout.razorpay.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    "connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com",
    'frame-src https://api.razorpay.com https://checkout.razorpay.com',
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
};

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
};

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function pickOption(item, key, raw) {
  const group = optionGroups[key];
  const choiceId = String(
    raw[key] ?? (key === 'milk' ? item.defaultMilk ?? group.choices[0].id : group.choices[0].id)
  );
  const choice = group.choices.find((entry) => entry.id === choiceId);
  if (!choice) throw httpError(400, `That ${group.label.toLowerCase()} is not available for ${item.name}.`);
  return choice;
}

/**
 * Validates the option ids against the menu and adds their prices server-side.
 * Labels only mention choices that differ from the drink's defaults.
 */
function selectOptions(item, raw) {
  if (raw == null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, 'Those drink options are not valid.');

  const offered = item.options ?? [];
  for (const key of Object.keys(raw)) {
    if (!offered.includes(key)) throw httpError(400, `${item.name} does not come with that option.`);
  }

  let extra = 0;
  let signature = '';
  const labels = [];

  if (offered.includes('size')) {
    const choice = pickOption(item, 'size', raw);
    extra += choice.price;
    signature += `size:${choice.id};`;
    if (choice.id !== optionGroups.size.choices[0].id) labels.push(choice.label);
  }

  if (offered.includes('milk')) {
    const choice = pickOption(item, 'milk', raw);
    const defaultId = item.defaultMilk ?? optionGroups.milk.choices[0].id;
    // The default milk is part of the listed drink price.
    if (choice.id !== defaultId) extra += choice.price;
    signature += `milk:${choice.id};`;
    if (choice.id !== defaultId) labels.push(choice.label);
  }

  if (offered.includes('shots')) {
    const max = Number(optionGroups.shots?.max) || 0;
    const shots = raw.shots === undefined ? 0 : Number(raw.shots);
    if (!Number.isInteger(shots) || shots < 0 || shots > max) {
      throw httpError(400, `Extra shots must be between 0 and ${max}.`);
    }
    extra += shots * optionGroups.shots.price;
    signature += `shots:${shots};`;
    if (shots > 0) labels.push(`${shots} extra shot${shots === 1 ? '' : 's'}`);
  }

  return { price: item.price + extra, signature, labels };
}

/**
 * Turns cart lines into server-priced lines. The client only ever sends ids,
 * quantities, and option ids, so a tampered price cannot reach the total.
 */
export function priceOrder(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw httpError(400, 'Your cart is empty.');
  if (lines.length > ORDER_LIMIT) throw httpError(400, `Please keep an order to ${ORDER_LIMIT} items or fewer.`);

  const seen = new Set();
  const items = [];
  let quantity = 0;

  for (const line of lines) {
    if (!line || typeof line !== 'object') throw httpError(400, 'That cart item is not valid.');
    const item = itemsById.get(String(line.id));
    if (!item) throw httpError(400, 'One of those items is no longer on the menu.');

    const selection = selectOptions(item, line.options);
    const signature = `${item.id}|${selection.signature}`;
    if (seen.has(signature)) throw httpError(400, 'That item is already in the cart.');
    seen.add(signature);

    const qty = Number(line.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10) {
      throw httpError(400, 'Quantities must be whole numbers between 1 and 10.');
    }
    quantity += qty;
    items.push({ id: item.id, name: item.name, price: selection.price, qty, options: selection.labels });
  }

  if (quantity > ORDER_LIMIT) throw httpError(400, `Please keep an order to ${ORDER_LIMIT} items or fewer.`);

  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const tax = Math.round(subtotal * menu.taxRate);
  return { items, subtotal, tax };
}

/** Validates the whole request and returns a complete, priced order. */
export function buildOrder(input) {
  if (!input || typeof input !== 'object') throw httpError(400, 'That order is not valid.');

  const mode = input.mode === 'delivery' ? 'delivery' : input.mode === 'pickup' ? 'pickup' : null;
  if (!mode) throw httpError(400, 'Please choose pickup or delivery.');

  const priced = priceOrder(input.items);
  const customer = input.customer && typeof input.customer === 'object' ? input.customer : {};

  const name = String(customer.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) throw httpError(400, 'Please add a name for the order.');

  const phone = String(customer.phone ?? '').trim();
  if (!/^[+()\d][\d\s().+-]{6,19}$/.test(phone)) {
    throw httpError(400, 'Please add a phone number we can reach you on.');
  }

  const slot = slotsById.get(String(input.time));
  if (!slot) throw httpError(400, 'Please choose a time.');

  const address = mode === 'delivery' ? String(input.address ?? '').trim().replace(/\s+/g, ' ') : '';
  if (mode === 'delivery' && (address.length < 10 || address.length > 240)) {
    throw httpError(400, 'Please add a delivery address (10–240 characters).');
  }

  const instructions = String(input.instructions ?? '').trim().replace(/\s+/g, ' ').slice(0, 240);
  const notes = String(input.notes ?? '').trim().slice(0, 200);
  const deliveryFee = mode === 'delivery' ? menu.delivery.fee : 0;
  const payment = input.payment === 'online' ? 'online' : 'later';

  return {
    id: `CS-${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`,
    ...priced,
    deliveryFee,
    total: priced.subtotal + priced.tax + deliveryFee,
    customer: { name, phone },
    mode,
    address,
    instructions,
    timeSlot: slot.id,
    timeSlotLabel: slot.label,
    notes,
    payment,
    paymentStatus: payment === 'online' ? 'pending' : 'later',
    status: 'new',
    statusHistory: [{ status: 'new', at: new Date().toISOString() }],
    createdAt: new Date().toISOString()
  };
}

/* ---------- accounts ---------- */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const users = new Map();

async function loadUsers() {
  let text;
  try {
    text = await readFile(usersFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      if (record?.email && record?.salt && record?.hash) users.set(record.email, record);
    } catch {
      // Skip a torn line rather than locking every account out.
    }
  }
}

async function loadSessionSecret() {
  if (process.env.SESSION_SECRET?.trim()) return process.env.SESSION_SECRET.trim();

  const file = path.join(dataDir, 'session.key');
  try {
    const existing = (await readFile(file, 'utf8')).trim();
    if (existing) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const secret = randomBytes(32).toString('hex');
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, secret, { mode: 0o600 });
  return secret;
}

await loadUsers();
const sessionSecret = await loadSessionSecret();

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(String(password), salt, 64).toString('hex') };
}

export function passwordMatches(record, password) {
  if (!record?.salt || !record?.hash) return false;
  const expected = Buffer.from(record.hash, 'hex');
  const actual = scryptSync(String(password), record.salt, 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function signSession(email, expires) {
  return createHmac('sha256', sessionSecret).update(`${email}.${expires}`).digest('base64url');
}

export function makeSessionToken(email, now = Date.now()) {
  const expires = now + SESSION_TTL;
  return `${Buffer.from(email).toString('base64url')}.${expires}.${signSession(email, expires)}`;
}

/** Returns the signed-in user for a session token, or null when it is stale or forged. */
export function readSessionUser(token, now = Date.now()) {
  if (typeof token !== 'string') return null;
  const [encoded, expires, signature] = token.split('.');
  if (!encoded || !expires || !signature) return null;

  const expiry = Number(expires);
  if (!Number.isFinite(expiry) || expiry <= now) return null;

  const email = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = signSession(email, expiry);
  if (expected.length !== signature.length) return null;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;

  const record = users.get(email);
  return record ? { email: record.email, name: record.name } : null;
}

function cookies(req) {
  const jar = {};
  const header = req.headers.cookie;
  if (!header) return jar;

  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    jar[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return jar;
}

function currentUser(req) {
  return readSessionUser(cookies(req)[SESSION_COOKIE]);
}

function sessionCookie(token) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}${SESSION_SECURE}`;
}

const CLEAR_COOKIE = `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${SESSION_SECURE}`;

export function normaliseEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

async function createAccount(input) {
  const name = String(input?.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) throw httpError(400, 'Please add your name.');

  const email = normaliseEmail(input?.email);
  if (email.length > 120 || !EMAIL_PATTERN.test(email)) {
    throw httpError(400, 'Please enter a valid email address.');
  }

  const password = String(input?.password ?? '');
  if (password.length < 8 || password.length > 200) {
    throw httpError(400, 'Passwords need at least 8 characters.');
  }
  if (users.has(email)) throw httpError(409, 'That email already has an account. Try signing in.');

  const { salt, hash } = hashPassword(password);
  const record = { email, name, salt, hash, createdAt: new Date().toISOString() };
  users.set(email, record);

  await mkdir(dataDir, { recursive: true });
  await appendFile(usersFile, `${JSON.stringify(record)}\n`, 'utf8');
  return { email, name };
}

function signIn(input) {
  const email = normaliseEmail(input?.email);
  const password = String(input?.password ?? '');
  const record = users.get(email);

  if (!record) {
    // Spend the same work on a missing account so timing does not reveal it.
    scryptSync(password.slice(0, 200) || 'x', 'coffee-shop-decoy', 64);
    throw httpError(401, 'That email or password is not right.');
  }
  if (!passwordMatches(record, password)) throw httpError(401, 'That email or password is not right.');
  return { email: record.email, name: record.name };
}

/* ---------- payments ---------- */

export function verifyRazorpaySignature(
  { orderId, paymentId, signature },
  secret = razorpayKeySecret
) {
  if (!secret || !orderId || !paymentId || !signature) return false;
  const expected = createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  return expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

function publicPaymentInfo() {
  return { provider: 'razorpay', enabled: razorpayReady, keyId: razorpayReady ? razorpayKeyId : null };
}

/** Creates the Razorpay order that the browser checkout then collects payment for. */
async function createRazorpayOrder(order) {
  if (!razorpayReady) throw httpError(503, 'Online payment is not switched on yet.');

  const auth = Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
    body: JSON.stringify({
      amount: order.total,
      currency: 'INR',
      receipt: order.id,
      notes: { orderId: order.id }
    })
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error(`razorpay order failed (${response.status}): ${detail.slice(0, 300)}`);
    throw httpError(502, 'We could not start the payment. Please try again, or pay later.');
  }

  const data = await response.json();
  if (typeof data?.id !== 'string') throw httpError(502, 'We could not start the payment. Please try again.');
  return data.id;
}

/* ---------- rate limiting ---------- */

const rateBuckets = new Map();

function isRateLimited(bucket, ip, limit) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const recent = (rateBuckets.get(key) ?? []).filter((time) => now - time < 60_000);
  recent.push(now);
  rateBuckets.set(key, recent);

  if (rateBuckets.size > 1000) {
    for (const [name, times] of rateBuckets) {
      if (!times.some((time) => now - time < 60_000)) rateBuckets.delete(name);
    }
  }
  return recent.length > limit;
}

function clientIp(req) {
  return req.socket.remoteAddress ?? 'unknown';
}

/* ---------- order storage ---------- */

async function readOrders() {
  let text;
  try {
    text = await readFile(ordersFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  const orders = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      orders.push(JSON.parse(line));
    } catch {
      // Skip a torn line rather than hiding every order behind one write error.
    }
  }
  return orders.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

let orderQueue = Promise.resolve();

/**
 * Serialises every read-modify-write so a status change cannot overwrite a new
 * order, and a new order cannot drop a status change.
 */
function editOrders(change) {
  const task = orderQueue.then(async () => {
    const orders = await readOrders();
    const result = await change(orders);
    await mkdir(dataDir, { recursive: true });
    const body = orders.map((order) => JSON.stringify(order)).join('\n');
    await writeFile(ordersFile, body ? `${body}\n` : '', 'utf8');
    return result;
  });

  orderQueue = task.then(() => {}, () => {});
  return task;
}

function isStaff(req) {
  const provided = req.headers['x-admin-key'];
  if (typeof provided !== 'string' || provided.length !== adminKey.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(adminKey));
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...SECURITY_HEADERS
  });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > BODY_LIMIT) {
      reject(httpError(413, 'That request is too large.'));
      return;
    }

    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        req.destroy();
        reject(httpError(413, 'That request is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, 'That request could not be read.'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(pathname, res, headOnly) {
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad request.');
    return;
  }

  if (relative.endsWith('/')) relative += 'index.html';
  const file = path.resolve(publicDir, `.${relative}`);
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) {
    sendText(res, 404, 'Not found.');
    return;
  }

  let info;
  try {
    info = await stat(file);
  } catch {
    sendText(res, 404, 'Not found.');
    return;
  }
  if (!info.isFile()) {
    sendText(res, 404, 'Not found.');
    return;
  }

  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS
  });
  if (headOnly) {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');

    // Same-origin only: a cookie-carrying cross-site POST never gets this far.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['sec-fetch-site'] === 'cross-site') {
      return sendJson(res, 403, { error: 'Cross-site requests are not allowed.' });
    }

    if (url.pathname === '/api/menu') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
      return sendJson(res, 200, { ...menu, payment: publicPaymentInfo() });
    }

    if (url.pathname === '/api/auth/signup' && req.method === 'POST') {
      if (isRateLimited('auth', clientIp(req), AUTH_LIMIT)) {
        return sendJson(res, 429, { error: 'Too many attempts. Give it a minute.' });
      }
      const user = await createAccount(await readJson(req));
      res.setHeader('Set-Cookie', sessionCookie(makeSessionToken(user.email)));
      return sendJson(res, 201, { user });
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      if (isRateLimited('auth', clientIp(req), AUTH_LIMIT)) {
        return sendJson(res, 429, { error: 'Too many attempts. Give it a minute.' });
      }
      const user = signIn(await readJson(req));
      res.setHeader('Set-Cookie', sessionCookie(makeSessionToken(user.email)));
      return sendJson(res, 200, { user });
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', CLEAR_COOKIE);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === '/api/auth/me') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
      const user = currentUser(req);
      if (!user) return sendJson(res, 401, { error: 'Not signed in.' });
      return sendJson(res, 200, { user });
    }

    if (url.pathname === '/api/orders/mine') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
      const user = currentUser(req);
      if (!user) return sendJson(res, 401, { error: 'Sign in to see your orders.' });

      const orders = (await readOrders()).filter((order) => order.email === user.email);
      return sendJson(res, 200, { user, orders, statusFlow: STATUS_FLOW });
    }

    if (url.pathname === '/api/orders') {
      if (req.method === 'GET') {
        if (!isStaff(req)) return sendJson(res, 401, { error: 'Staff key required.' });
        return sendJson(res, 200, { orders: await readOrders(), statusFlow: STATUS_FLOW });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });

      if (isRateLimited('order', clientIp(req), RATE_LIMIT)) {
        return sendJson(res, 429, { error: 'That is a lot of orders. Give us a minute.' });
      }

      const user = currentUser(req);
      const order = buildOrder(await readJson(req));

      if (order.payment === 'online') {
        if (!razorpayReady) {
          return sendJson(res, 503, {
            error: 'Online payment is not switched on yet. Choose pay later instead.'
          });
        }
        order.razorpayOrderId = await createRazorpayOrder(order);
        order.paymentStatus = 'pending';
      }

      if (user) order.email = user.email;
      await editOrders((orders) => orders.push(order));

      console.log(`order ${order.id} · ${order.mode} · ${order.items.length} line(s) · INR ${(order.total / 100).toFixed(2)} · ${order.payment}`);
      return sendJson(res, 201, {
        id: order.id,
        mode: order.mode,
        address: order.address,
        instructions: order.instructions,
        subtotal: order.subtotal,
        tax: order.tax,
        deliveryFee: order.deliveryFee,
        total: order.total,
        timeSlotLabel: order.timeSlotLabel,
        createdAt: order.createdAt,
        payment: order.payment,
        paymentStatus: order.paymentStatus,
        razorpay: order.razorpayOrderId
          ? { keyId: razorpayKeyId, orderId: order.razorpayOrderId, amount: order.total }
          : null,
        trackable: Boolean(user)
      });
    }

    const paidMatch = url.pathname.match(/^\/api\/orders\/(CS-[A-Z0-9]{6})\/paid$/);
    if (paidMatch && req.method === 'POST') {
      if (!razorpayReady) return sendJson(res, 503, { error: 'Online payment is not switched on yet.' });
      if (isRateLimited('paid', clientIp(req), RATE_LIMIT)) {
        return sendJson(res, 429, { error: 'That is a lot of payment updates. Give us a minute.' });
      }

      const proof = await readJson(req);
      const id = paidMatch[1];

      const updated = await editOrders((orders) => {
        const order = orders.find((entry) => entry.id === id);
        if (!order) throw httpError(404, 'That order is not on file.');
        if (order.payment !== 'online') throw httpError(400, 'That order is not an online payment.');
        if (order.paymentStatus === 'paid') return order;
        if (order.razorpayOrderId !== proof?.razorpay_order_id) {
          throw httpError(400, 'That payment does not belong to this order.');
        }
        if (!verifyRazorpaySignature({
          orderId: order.razorpayOrderId,
          paymentId: proof?.razorpay_payment_id,
          signature: proof?.razorpay_signature
        })) {
          throw httpError(400, 'We could not verify that payment.');
        }

        order.paymentStatus = 'paid';
        order.paymentId = String(proof.razorpay_payment_id).slice(0, 64);
        order.paidAt = new Date().toISOString();
        return order;
      });

      return sendJson(res, 200, { id: updated.id, paymentStatus: updated.paymentStatus });
    }

    const statusMatch = url.pathname.match(/^\/api\/orders\/(CS-[A-Z0-9]{6})$/);
    if (statusMatch && req.method === 'PATCH') {
      if (!isStaff(req)) return sendJson(res, 401, { error: 'Staff key required.' });

      const { status } = await readJson(req);
      const updated = await editOrders((orders) => {
        const order = orders.find((entry) => entry.id === statusMatch[1]);
        if (!order) throw httpError(404, 'That order is not on file.');

        const flow = STATUS_FLOW[order.mode === 'delivery' ? 'delivery' : 'pickup'];
        if (!flow.some((entry) => entry.id === status)) {
          throw httpError(400, 'That is not a status this order can move to.');
        }

        order.status = status;
        order.statusHistory = Array.isArray(order.statusHistory) ? order.statusHistory : [];
        order.statusHistory.push({ status, at: new Date().toISOString() });
        delete order.cancelledAt;
        return order;
      });

      return sendJson(res, 200, { id: updated.id, status: updated.status, statusHistory: updated.statusHistory });
    }

    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed.');

    return serveStatic(url.pathname, res, req.method === 'HEAD');
  } catch (error) {
    const status = Number(error.status) || 500;
    if (status === 500) console.error(error);
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status === 500 ? 'Something went wrong. Please try again.' : error.message
      });
    } else {
      res.end();
    }
  }
});

const port = Number(process.env.PORT) || 4321;

if (import.meta.main) {
  server.listen(port, process.env.HOST?.trim() || '127.0.0.1', () => {
    console.log(`Coffee Shop is open at http://localhost:${port}`);
    console.log(`Staff orders: http://localhost:${port}/orders.html`);
    console.log(`Razorpay: ${razorpayReady ? 'configured' : 'not configured (set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET)'}`);
    if (!process.env.ADMIN_KEY) console.log(`Staff key: ${adminKey} (set ADMIN_KEY to change)`);
  });
}
