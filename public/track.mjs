const $ = (selector) => document.querySelector(selector);
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const price = (paise) => {
  const value = currency.format(Number(paise || 0) / 100);
  return Number(paise || 0) % 100 === 0 ? value.replace(/\.00$/, '') : value;
};
const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' });

const els = {
  signedOut: $('#track-signed-out'),
  signedIn: $('#track-signed-in'),
  list: $('#track-list'),
  summary: $('#track-summary'),
  refresh: $('#track-refresh'),
  error: $('#track-error'),
  loadError: $('#track-load-error')
};

let busy = false;

function make(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time not recorded' : dateTime.format(date);
}

function showError(target, message) {
  target.textContent = message;
  target.hidden = false;
}

function paymentBadge(order) {
  if (order.paymentStatus === 'paid') return make('span', 'badge badge--paid', 'Paid online');
  if (order.payment === 'online') return make('span', 'badge badge--due', 'Payment pending');
  return make('span', 'badge', 'Pay later');
}

function buildSteps(order, flow) {
  const steps = make('ol', 'track__steps');
  const labels = Array.isArray(flow) ? flow : [];
  const current = labels.findIndex((step) => step.id === order.status);
  const cancelled = order.status === 'cancelled';

  labels.forEach((step, index) => {
    const item = make('li', 'track__step');
    item.classList.toggle('is-done', !cancelled && current >= 0 && index < current);
    item.classList.toggle('is-current', !cancelled && index === current);
    item.classList.toggle('is-cancelled', cancelled && step.id === 'cancelled');
    item.append(make('span', 'track__dot'), make('span', 'track__step-label', step.label));
    steps.append(item);
  });

  return steps;
}

function buildOrder(order, statusFlow) {
  const mode = order.mode === 'delivery' ? 'delivery' : 'pickup';
  const flow = statusFlow?.[mode] ?? [];
  const card = make('article', 'track__card');

  const head = make('header', 'track__card-head');
  const heading = make('div');
  heading.append(
    make('p', 'ticket__id', order.id || 'CS-??????'),
    make('p', 'track__meta', `${mode === 'delivery' ? 'Delivery' : 'Pickup'} · ${formatDate(order.createdAt)}`)
  );
  const badges = make('div', 'ticket__badges');
  badges.append(make('span', `badge badge--${mode}`, mode === 'delivery' ? 'Delivery' : 'Pickup'), paymentBadge(order));
  head.append(heading, badges);
  card.append(head);

  card.append(buildSteps(order, flow));

  const items = make('ul', 'track__items');
  for (const item of Array.isArray(order.items) ? order.items : []) {
    const line = make('li', 'track__item');
    const label = make('span', '', `${item.qty} × ${item.name}`);
    if (Array.isArray(item.options) && item.options.length) {
      label.append(make('small', 'track__options', item.options.join(' · ')));
    }
    line.append(label, make('span', '', price(Number(item.price) * Number(item.qty))));
    items.append(line);
  }
  card.append(items);

  if (order.mode === 'delivery' && order.address) {
    card.append(make('p', 'track__address', `Delivering to ${order.address}`));
  }
  if (order.instructions) {
    card.append(make('p', 'track__address', `Instructions: ${order.instructions}`));
  }

  const foot = make('footer', 'track__card-foot');
  foot.append(
    make('span', '', order.timeSlotLabel || 'Time not set'),
    make('span', 'ticket__total', price(order.total))
  );
  card.append(foot);

  return card;
}

async function load({ silent = false } = {}) {
  if (busy) return;
  busy = true;
  if (!silent) els.refresh.disabled = true;
  els.error.hidden = true;
  els.loadError.hidden = true;

  try {
    const me = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (me.status === 401) {
      els.signedOut.hidden = false;
      els.signedIn.hidden = true;
      return;
    }
    if (!me.ok) throw new Error('We could not check your account.');

    els.signedOut.hidden = true;
    els.signedIn.hidden = false;

    const response = await fetch('/api/orders/mine', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (response.status === 401) {
      els.signedOut.hidden = false;
      els.signedIn.hidden = true;
      return;
    }
    if (!response.ok) throw new Error('We could not load your orders.');

    const data = await response.json();
    const orders = Array.isArray(data.orders) ? data.orders : [];

    els.summary.textContent = orders.length === 0
      ? 'No orders yet. Order something and it will show up here.'
      : `${orders.length} ${orders.length === 1 ? 'order' : 'orders'} · updated ${clock.format(new Date())}`;

    if (orders.length === 0) {
      els.list.replaceChildren(
        make('p', 'staff__empty', 'Nothing here yet. Sign in, order a coffee, and this page will follow it from the counter to your hand.')
      );
      return;
    }

    els.list.replaceChildren(...orders.map((order) => buildOrder(order, data.statusFlow)));
  } catch (error) {
    showError(silent ? els.error : els.loadError, error.message);
  } finally {
    busy = false;
    els.refresh.disabled = false;
  }
}

els.refresh.addEventListener('click', () => load());

// Poll only while the tab is visible, so a background tab doesn't keep asking.
setInterval(() => {
  if (document.visibilityState === 'visible') load({ silent: true });
}, 20_000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') load({ silent: true });
});

load();
