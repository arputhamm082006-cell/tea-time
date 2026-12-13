const $ = (selector) => document.querySelector(selector);
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const price = (paise) => {
  const value = currency.format(Number(paise || 0) / 100);
  return Number(paise || 0) % 100 === 0 ? value.replace(/\.00$/, '') : value;
};
const STORAGE_KEY = 'cs-staff-key';
const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

const els = {
  gate: $('#gate'),
  board: $('#board'),
  keyForm: $('#key-form'),
  key: $('#staff-key'),
  keyError: $('#key-error'),
  refresh: $('#refresh'),
  lock: $('#lock'),
  summary: $('#orders-summary'),
  boardError: $('#board-error'),
  list: $('#orders-list')
};

let key = sessionStorage.getItem(STORAGE_KEY) ?? '';
let busy = false;
let statusFlow = null;

function make(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function showGate(message = '') {
  els.gate.hidden = false;
  els.board.hidden = true;
  els.keyError.hidden = !message;
  els.keyError.textContent = message;
  els.key.focus();
}

function showBoard() {
  els.gate.hidden = true;
  els.board.hidden = false;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time not recorded' : dateTime.format(date);
}

function showBoardError(message) {
  els.boardError.textContent = message;
  els.boardError.hidden = false;
}

async function unlock(candidate, { silent = false } = {}) {
  if (busy) return;
  busy = true;
  els.keyError.hidden = true;
  els.boardError.hidden = true;

  try {
    const response = await fetch('/api/orders', {
      headers: { 'X-Admin-Key': candidate, Accept: 'application/json' },
      cache: 'no-store'
    });

    if (response.status === 401) {
      key = '';
      sessionStorage.removeItem(STORAGE_KEY);
      els.key.value = '';
      showGate('That key did not match.');
      return;
    }
    if (!response.ok) throw new Error('The order book could not be loaded.');

    const data = await response.json();
    key = candidate;
    statusFlow = data.statusFlow ?? null;
    sessionStorage.setItem(STORAGE_KEY, key);
    els.key.value = '';
    showBoard();
    renderOrders(Array.isArray(data.orders) ? data.orders : []);
  } catch {
    if (silent) {
      showGate('Could not reach the order book. Check that the server is running, then try the key again.');
    } else {
      showBoard();
      showBoardError('Could not refresh the order book. Check the server and try again.');
    }
  } finally {
    busy = false;
  }
}

function paymentBadge(order) {
  if (order.paymentStatus === 'paid') return make('span', 'badge badge--paid', 'Paid online');
  if (order.payment === 'online') return make('span', 'badge badge--due', 'Payment pending');
  return make('span', 'badge', 'Pay later');
}

function buildTicket(order) {
  const mode = order.mode === 'delivery' ? 'delivery' : 'pickup';
  const flow = statusFlow?.[mode] ?? [];
  const statusLabel = flow.find((step) => step.id === order.status)?.label || order.status || 'new';
  const ticket = make('article', 'ticket');

  const head = make('header', 'ticket__head');
  const heading = make('div');
  heading.append(
    make('p', 'ticket__id', order.id || 'CS-??????'),
    make('p', 'ticket__time', formatDate(order.createdAt))
  );

  const badges = make('div', 'ticket__badges');
  badges.append(
    make('span', `badge badge--${mode}`, mode === 'delivery' ? 'Delivery' : 'Pickup'),
    make('span', 'badge', statusLabel),
    paymentBadge(order)
  );
  head.append(heading, badges);

  const body = make('div', 'ticket__body');
  const customer = make('p', 'ticket__customer');
  customer.append(`${order.customer?.name || 'Guest'} · `);
  const phone = String(order.customer?.phone || '');
  if (phone) {
    const link = make('a', '', phone);
    link.href = `tel:${phone.replace(/[^\d+]/g, '')}`;
    customer.append(link);
  } else {
    customer.append('No phone');
  }
  body.append(customer);

  if (mode === 'delivery' && order.address) {
    body.append(make('p', 'ticket__address', order.address));
  }

  const items = make('ul', 'ticket__items');
  for (const item of Array.isArray(order.items) ? order.items : []) {
    const line = make('li', 'ticket__item');
    const info = make('span', '', `${item.qty} × ${item.name}`);
    if (Array.isArray(item.options) && item.options.length) {
      info.append(make('small', 'ticket__options', item.options.join(' · ')));
    }
    line.append(info, make('span', '', price(Number(item.price) * Number(item.qty))));
    items.append(line);
  }
  body.append(items);

  if (order.instructions) body.append(make('p', 'ticket__notes', `Instructions: ${order.instructions}`));
  if (order.notes) body.append(make('p', 'ticket__notes', `Note: ${order.notes}`));

  const foot = make('footer', 'ticket__foot');
  foot.append(
    make('span', '', order.timeSlotLabel || order.pickupLabel || 'Time not set'),
    make('span', 'ticket__total', price(order.total))
  );

  const controls = make('div', 'ticket__controls');
  const select = make('select', 'ticket__status');
  select.setAttribute('aria-label', `Status for order ${order.id || ''}`);
  for (const step of flow) {
    const option = make('option', '', step.label);
    option.value = step.id;
    select.append(option);
  }
  select.value = order.status || 'new';
  select.addEventListener('change', () => updateStatus(order.id, select.value));
  controls.append(select);

  ticket.append(head, body, foot, controls);
  return ticket;
}

async function updateStatus(id, status) {
  els.boardError.hidden = true;

  try {
    const response = await fetch(`/api/orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': key, Accept: 'application/json' },
      body: JSON.stringify({ status })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'That status did not save.');
    await unlock(key);
  } catch (error) {
    showBoardError(error.message);
    await unlock(key).catch(() => {});
  }
}

function renderOrders(orders) {
  els.list.replaceChildren();

  const stamp = clock.format(new Date());
  els.summary.textContent = orders.length === 0
    ? 'No orders yet.'
    : `${orders.length} ${orders.length === 1 ? 'order' : 'orders'} on file · updated ${stamp}`;

  if (orders.length === 0) {
    els.list.append(
      make('p', 'staff__empty', 'No orders yet. New pickup and delivery tickets will show up here as soon as someone checks out.')
    );
    return;
  }

  els.list.append(...orders.map(buildTicket));
}

els.keyForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!els.keyForm.reportValidity()) return;
  unlock(els.key.value.trim());
});

els.refresh.addEventListener('click', () => {
  if (key) unlock(key);
  else showGate();
});

els.lock.addEventListener('click', () => {
  key = '';
  sessionStorage.removeItem(STORAGE_KEY);
  els.key.value = '';
  els.list.replaceChildren();
  els.summary.textContent = 'Locked.';
  showGate();
});

if (key) {
  showBoard();
  els.summary.textContent = 'Opening the order book…';
  unlock(key, { silent: true });
} else {
  showGate();
}
