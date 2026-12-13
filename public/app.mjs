document.documentElement.classList.add('js');

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const price = (paise) => {
  const value = currency.format(paise / 100);
  return paise % 100 === 0 ? value.replace(/\.00$/, '') : value;
};
const categoryIcons = {
  espresso: 'icon-cup',
  cold: 'icon-glass',
  tea: 'icon-leaf',
  pastry: 'icon-croissant',
  cake: 'icon-cake',
  food: 'icon-toast'
};

const state = {
  menu: null,
  cart: new Map(),
  category: 'all',
  submitting: false,
  showingSuccess: false,
  user: null
};

const els = {
  hero: $('#hero'),
  header: $('.site-header'),
  grid: $('#menu-grid'),
  filters: $('#menu-filters'),
  itemTemplate: $('#item-template'),
  lineTemplate: $('#line-template'),
  options: $('#options'),
  optionsForm: $('#options-form'),
  optionsTitle: $('#options-title'),
  optionsDesc: $('#options-desc'),
  optionsGroups: $('#options-groups'),
  optionsTotal: $('#options-total'),
  optionsAdd: $('#options-add'),
  optionsClose: $('#options-close'),
  optionsCancel: $('#options-cancel'),
  cart: $('#cart'),
  cartOpen: $('#cart-open'),
  cartClose: $('#cart-close'),
  cartCount: $('#cart-count'),
  cartEmpty: $('#cart-empty'),
  cartContents: $('#cart-contents'),
  cartLines: $('#cart-lines'),
  cartTotals: $('#cart-totals'),
  checkout: $('#checkout'),
  formError: $('#form-error'),
  placeOrder: $('#place-order'),
  placeOrderLabel: $('#place-order-label'),
  placeOrderTotal: $('#place-order-total'),
  time: $('#time'),
  addressField: $('#address-field'),
  address: $('#address'),
  instructionsField: $('#instructions-field'),
  instructions: $('#instructions'),
  paymentHint: $('#payment-hint'),
  payOnline: $('#pay-online'),
  payLater: $('input[name="payment"][value="later"]'),
  payLaterLabel: $('#pay-later-label'),
  checkoutNote: $('#checkout-note'),
  success: $('#order-success'),
  successId: $('#success-id'),
  successMode: $('#success-mode'),
  successTime: $('#success-time'),
  successAddressRow: $('#success-address-row'),
  successAddress: $('#success-address'),
  successNote: $('#success-note'),
  successTotal: $('#success-total'),
  successTrack: $('#success-track'),
  orderDone: $('#order-done'),
  account: $('#account'),
  accountOpen: $('#account-open'),
  accountLabel: $('#account-label'),
  accountClose: $('#account-close'),
  authSignedOut: $('#auth-signed-out'),
  authSignedIn: $('#auth-signed-in'),
  authName: $('#auth-name'),
  authEmail: $('#auth-email'),
  tabLogin: $('#tab-login'),
  tabSignup: $('#tab-signup'),
  loginForm: $('#login-form'),
  signupForm: $('#signup-form'),
  loginError: $('#login-error'),
  signupError: $('#signup-error'),
  authSignout: $('#auth-signout'),
  browseMenu: $('#browse-menu'),
  srStatus: $('#sr-status')
};

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let announceTimer = 0;

/* ---------- menu ---------- */

async function loadMenu() {
  try {
    const response = await fetch('/api/menu', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Menu request failed.');
    state.menu = await response.json();
    renderFilters();
    renderMenu();
    renderTimeSlots();
    syncPayment();
    syncMode();
  } catch {
    showMenuError();
  }
}

function showMenuError() {
  const message = document.createElement('p');
  message.className = 'menu__loading';
  message.setAttribute('role', 'status');
  message.append('We could not load the menu. ');

  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Try again';
  retry.addEventListener('click', () => {
    const loading = document.createElement('p');
    loading.className = 'menu__loading';
    loading.setAttribute('role', 'status');
    loading.textContent = "Loading today's menu…";
    els.grid.replaceChildren(loading);
    loadMenu();
  });

  message.append(retry);
  els.grid.replaceChildren(message);
}

function renderFilters() {
  els.filters.replaceChildren();
  const categories = [{ id: 'all', name: 'Everything' }, ...state.menu.categories];

  for (const category of categories) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.dataset.filter = category.id;
    button.textContent = category.name;
    button.setAttribute('aria-pressed', String(category.id === state.category));
    button.addEventListener('click', () => {
      setCategory(category.id);
      announce(`Showing ${category.name}.`);
    });
    els.filters.append(button);
  }
}

function setCategory(id) {
  state.category = id;
  for (const chip of $$('.chip', els.filters)) {
    chip.setAttribute('aria-pressed', String(chip.dataset.filter === id));
  }
  for (const card of $$('.item', els.grid)) {
    card.hidden = id !== 'all' && card.dataset.category !== id;
  }
}

function renderMenu() {
  els.grid.replaceChildren();

  state.menu.items.forEach((item, index) => {
    const card = els.itemTemplate.content.firstElementChild.cloneNode(true);
    card.dataset.category = item.category;
    card.style.setProperty('--i', Math.min(index, 8));
    $('.item__icon use', card).setAttribute('href', `#${categoryIcons[item.category] ?? 'icon-cup'}`);
    $('.item__price', card).textContent = price(item.price);
    $('.item__name', card).textContent = item.name;
    $('.item__desc', card).textContent = item.description;

    const tag = $('.item__tag', card);
    if (item.tags?.length) {
      tag.textContent = item.tags[0];
      tag.hidden = false;
    }

    const add = $('.item__add', card);
    add.setAttribute('aria-label', item.options?.length
      ? `Choose options for ${item.name}, from ${price(item.price)}`
      : `Add ${item.name} to cart, ${price(item.price)}`);
    add.addEventListener('click', () => {
      if (item.options?.length) openOptions(item, add);
      else addToCart(item, {}, add);
    });
    els.grid.append(card);
  });

  setCategory(state.category);
}

function renderTimeSlots() {
  els.time.replaceChildren(
    ...state.menu.timeSlots.map((slot) => {
      const option = document.createElement('option');
      option.value = slot.id;
      option.textContent = slot.label;
      return option;
    })
  );
}

/* ---------- cart ---------- */

function defaultsFor(item) {
  const selected = {};
  for (const key of item.options ?? []) {
    if (key === 'shots') selected.shots = 0;
    else if (key === 'milk') selected.milk = item.defaultMilk ?? state.menu.options.milk.choices[0].id;
    else selected[key] = state.menu.options[key].choices[0].id;
  }
  return selected;
}

function optionChoices(key) {
  if (key !== 'shots') return state.menu.options[key].choices;

  const { max, price: shotPrice } = state.menu.options.shots;
  return Array.from({ length: max + 1 }, (_, count) => ({
    id: String(count),
    label: count === 0 ? 'None' : `${count} extra shot${count === 1 ? '' : 's'}`,
    price: count * shotPrice
  }));
}

// The default milk is part of the listed drink price.
function choicePrice(item, key, choice) {
  if (key === 'milk' && choice.id === (item.defaultMilk ?? state.menu.options.milk.choices[0].id)) {
    return 0;
  }
  return choice.price ?? 0;
}

function unitPrice(item, selected) {
  let total = item.price;

  for (const key of item.options ?? []) {
    if (key === 'shots') {
      total += Number(selected.shots ?? 0) * state.menu.options.shots.price;
      continue;
    }
    const choice = optionChoices(key).find((entry) => entry.id === selected[key]);
    if (choice) total += choicePrice(item, key, choice);
  }

  return total;
}

function describeOptions(item, selected) {
  const labels = [];

  for (const key of item.options ?? []) {
    if (key === 'shots') {
      const shots = Number(selected.shots ?? 0);
      if (shots > 0) labels.push(`${shots} extra shot${shots === 1 ? '' : 's'}`);
      continue;
    }

    if (key === 'milk' && selected.milk === (item.defaultMilk ?? state.menu.options.milk.choices[0].id)) {
      continue;
    }

    const choices = optionChoices(key);
    if (selected[key] === choices[0].id) continue;
    const choice = choices.find((entry) => entry.id === selected[key]);
    if (choice) labels.push(choice.label);
  }

  return labels.join(' · ');
}

function lineKey(item, selected) {
  return `${item.id}|${(item.options ?? []).map((key) => `${key}:${selected[key] ?? ''}`).join('|')}`;
}

const cartCount = () => [...state.cart.values()].reduce((sum, line) => sum + line.qty, 0);

function updateCartCount(bump = false) {
  const count = cartCount();
  els.cartCount.textContent = String(count);
  els.cartCount.classList.toggle('is-zero', count === 0);
  els.cartOpen.setAttribute('aria-label', `Open cart, ${count} item${count === 1 ? '' : 's'}`);
  if (bump) {
    els.cartCount.classList.remove('bump');
    void els.cartCount.offsetWidth;
    els.cartCount.classList.add('bump');
  }
}

function getMode() {
  return $('input[name="mode"]:checked', els.checkout)?.value === 'delivery' ? 'delivery' : 'pickup';
}

function getPayment() {
  return $('input[name="payment"]:checked', els.checkout)?.value === 'online' ? 'online' : 'later';
}

function paymentReady() {
  return Boolean(state.menu?.payment?.enabled);
}

/** Online payment stays visible but disabled until the Razorpay keys exist. */
function syncPayment() {
  const ready = paymentReady();
  els.payOnline.disabled = !ready;

  if (!ready) {
    els.payOnline.checked = false;
    els.payLater.checked = true;
    els.paymentHint.textContent = 'Online payment is not switched on yet. Pay later for now.';
    els.paymentHint.hidden = false;
    return;
  }

  els.paymentHint.textContent = getPayment() === 'online'
    ? 'UPI, cards, and netbanking through Razorpay.'
    : 'Pay when you collect it.';
  els.paymentHint.hidden = false;
}

function totalsFor(lines, mode = getMode()) {
  const subtotal = lines.reduce((sum, line) => sum + unitPrice(line.item, line.selected) * line.qty, 0);
  const tax = Math.round(subtotal * state.menu.taxRate);
  const deliveryFee = mode === 'delivery' ? state.menu.delivery.fee : 0;
  return { subtotal, tax, deliveryFee, total: subtotal + tax + deliveryFee };
}

function syncMode() {
  const mode = getMode();
  const delivery = mode === 'delivery';

  els.addressField.hidden = !delivery;
  els.address.required = delivery;
  els.instructionsField.hidden = !delivery;
  els.payLaterLabel.textContent = delivery ? 'Pay on delivery' : 'Pay at the counter';
  els.checkoutNote.textContent = delivery
    ? 'Delivery is within 5 km and takes 30–40 minutes.'
    : "We'll have it ready at the counter.";
  if (!state.submitting) {
    els.placeOrderLabel.textContent = delivery ? 'Place delivery order' : 'Place pickup order';
  }

  syncPayment();
  renderCart();
}

function addToCart(item, selected, button) {
  const key = lineKey(item, selected);
  const line = state.cart.get(key) ?? { key, item, selected, qty: 0 };
  if (line.qty >= 10) {
    announce(`Ten is the most ${item.name} we can fit in one order.`);
    return;
  }

  line.qty += 1;
  state.cart.set(key, line);
  renderCart();
  updateCartCount(true);

  const extras = describeOptions(item, selected);
  announce(`${item.name}${extras ? `, ${extras}` : ''} added. ${cartCount()} in your cart.`);
  flashAdd(button);
}

function flashAdd(button) {
  if (!button) return;
  button.classList.add('is-added');
  const label = $('.item__add-label', button);
  if (label) label.textContent = 'Added';
  clearTimeout(button.addedTimer);
  button.addedTimer = setTimeout(() => {
    button.classList.remove('is-added');
    if (label) label.textContent = 'Add';
  }, 1100);
}

function changeQty(key, delta) {
  const line = state.cart.get(key);
  if (!line) return;

  const next = line.qty + delta;
  if (next <= 0) {
    removeLine(key);
    return;
  }
  if (next > 10) {
    announce('Ten is the most of one item we can fit in one order.');
    return;
  }

  line.qty = next;
  renderCart();
  updateCartCount(delta > 0);
  announce(`${line.item.name}: ${next}.`);
}

function removeLine(key) {
  const line = state.cart.get(key);
  if (!line) return;
  state.cart.delete(key);
  renderCart();
  updateCartCount();
  announce(`${line.item.name} removed from the cart.`);
}

function buildLine(line) {
  const { item, selected, qty, key } = line;
  const node = els.lineTemplate.content.firstElementChild.cloneNode(true);
  const extras = describeOptions(item, selected);
  const fullName = extras ? `${item.name}, ${extras}` : item.name;
  const unit = unitPrice(item, selected);

  node.dataset.key = key;
  $('.line__name', node).textContent = item.name;
  const optionsEl = $('.line__options', node);
  optionsEl.textContent = extras;
  optionsEl.hidden = !extras;
  $('.line__unit', node).textContent = `${price(unit)} each`;
  $('.qty__value', node).textContent = String(qty);
  $('.line__total', node).textContent = price(unit * qty);
  $('.qty', node).setAttribute('aria-label', `Quantity for ${fullName}`);
  $('[data-delta="-1"]', node).setAttribute('aria-label', `Decrease ${fullName} quantity`);
  $('[data-delta="1"]', node).setAttribute('aria-label', `Increase ${fullName} quantity`);
  $('.line__remove', node).setAttribute('aria-label', `Remove ${fullName} from cart`);
  return node;
}

function totalRow(label, value, className = '') {
  const row = document.createElement('div');
  if (className) row.className = className;
  const name = document.createElement('span');
  name.textContent = label;
  const amount = document.createElement('span');
  amount.textContent = price(value);
  row.append(name, amount);
  return row;
}

function renderCart() {
  const lines = [...state.cart.values()];
  const empty = lines.length === 0;

  els.cartEmpty.hidden = !empty;
  els.cartContents.hidden = empty;

  if (empty) {
    els.cartLines.replaceChildren();
    els.cartTotals.replaceChildren();
    return;
  }

  els.cartLines.replaceChildren(...lines.map(buildLine));

  const totals = totalsFor(lines);
  const rows = [
    totalRow('Subtotal', totals.subtotal),
    totalRow(state.menu.taxLabel, totals.tax)
  ];
  if (totals.deliveryFee) rows.push(totalRow(state.menu.delivery.label, totals.deliveryFee));
  rows.push(totalRow('Total', totals.total, 'total'));
  els.cartTotals.replaceChildren(...rows);
  els.placeOrderTotal.textContent = price(totals.total);
}

function openCart() {
  if (state.showingSuccess) resetAfterSuccess();
  syncMode();
  if (!els.cart.open) els.cart.showModal();
  $('.cart__body', els.cart).scrollTop = 0;
  els.cartClose.focus();
}

function resetAfterSuccess() {
  state.showingSuccess = false;
  els.success.hidden = true;
  els.formError.hidden = true;
  els.checkout.reset();
  syncMode();
}

/* ---------- drink options ---------- */

function buildOptionGroup(item, key) {
  const group = state.menu.options[key];
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'opt-group';

  const legend = document.createElement('legend');
  legend.textContent = group.label;
  fieldset.append(legend);

  const row = document.createElement('div');
  row.className = 'opt-row';

  for (const choice of optionChoices(key)) {
    const label = document.createElement('label');
    label.className = 'opt';

    const input = document.createElement('input');
    input.type = 'radio';
    input.name = `opt-${key}`;
    input.value = choice.id;
    input.checked = String(state.optionSelection[key]) === choice.id;
    input.addEventListener('change', () => {
      state.optionSelection[key] = key === 'shots' ? Number(choice.id) : choice.id;
      updateOptionsTotal();
    });

    const text = document.createElement('span');
    text.textContent = choice.label;
    label.append(input, text);

    const delta = key === 'shots'
      ? Number(choice.id) * state.menu.options.shots.price
      : choicePrice(item, key, choice);

    if (delta > 0) {
      const extra = document.createElement('span');
      extra.className = 'opt__price';
      extra.textContent = `+${price(delta)}`;
      label.append(extra);
    } else if ((choice.price ?? 0) > 0) {
      const included = document.createElement('span');
      included.className = 'opt__price';
      included.textContent = 'Included';
      label.append(included);
    }

    row.append(label);
  }

  fieldset.append(row);
  return fieldset;
}

function updateOptionsTotal() {
  if (!state.optionItem) return;
  els.optionsTotal.textContent = price(unitPrice(state.optionItem, state.optionSelection));
}

function openOptions(item, button) {
  state.optionItem = item;
  state.optionButton = button;
  state.optionSelection = defaultsFor(item);

  els.optionsTitle.textContent = item.name;
  els.optionsDesc.textContent = item.description;
  els.optionsGroups.replaceChildren(...(item.options ?? []).map((key) => buildOptionGroup(item, key)));
  updateOptionsTotal();

  if (!els.options.open) els.options.showModal();
  $('input', els.optionsGroups)?.focus();
}

function readOptions(item) {
  const form = new FormData(els.optionsForm);
  const selected = {};

  for (const key of item.options ?? []) {
    const value = form.get(`opt-${key}`);
    selected[key] = key === 'shots' ? Number(value) : String(value);
  }

  return selected;
}

/* ---------- checkout ---------- */

function setSubmitting(busy) {
  state.submitting = busy;
  els.placeOrder.disabled = busy;
  els.placeOrder.setAttribute('aria-busy', String(busy));
  els.placeOrderLabel.textContent = busy
    ? 'Placing order…'
    : getMode() === 'delivery'
      ? 'Place delivery order'
      : 'Place pickup order';
}

function showFormError(message) {
  els.formError.textContent = message;
  els.formError.hidden = false;
  els.formError.tabIndex = -1;
  els.formError.focus();
}

function showSuccess(data) {
  state.showingSuccess = true;
  els.cartEmpty.hidden = true;
  els.cartContents.hidden = true;
  els.success.hidden = false;
  els.successId.textContent = data.id;
  els.successMode.textContent = data.mode === 'delivery' ? 'Delivery' : 'Pickup';
  els.successTime.textContent = data.timeSlotLabel;
  els.successAddressRow.hidden = data.mode !== 'delivery';
  els.successAddress.textContent = data.mode === 'delivery' ? data.address : '';
  els.successNote.textContent = successNote(data);
  els.successTrack.hidden = !data.trackable;
  els.successTotal.textContent = price(data.total);
  state.cart.clear();
  updateCartCount();
  els.formError.hidden = true;
  $('.cart__body', els.cart).scrollTop = 0;
  announce(`Order ${data.id} placed for ${data.mode === 'delivery' ? 'delivery' : 'pickup'}, ${data.timeSlotLabel}.`);
  els.orderDone.focus();
}

function successNote(data) {
  if (data.paymentStatus === 'paid') return 'Paid online. We will get it moving.';
  if (data.payment === 'online') {
    return data.paymentError
      ? `Your order is saved, but the payment did not finish: ${data.paymentError} You can pay when you collect it.`
      : 'Your order is saved. Payment is still pending.';
  }
  return data.mode === 'delivery'
    ? "We'll call before we head over. Pay on delivery."
    : 'Show this order number at the counter. Pay when you pick up.';
}

/* ---------- payments ---------- */

function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('we could not open the payment window.'));
    document.head.append(script);
  });
}

/** Opens Razorpay Checkout and resolves with the signed proof it hands back. */
async function collectPayment(order, customer) {
  await loadRazorpay();

  return new Promise((resolve, reject) => {
    const checkout = new window.Razorpay({
      key: order.razorpay.keyId,
      order_id: order.razorpay.orderId,
      amount: order.razorpay.amount,
      currency: 'INR',
      name: 'Coffee Shop',
      description: `Order ${order.id}`,
      prefill: { name: String(customer.name ?? ''), contact: String(customer.phone ?? '') },
      theme: { color: '#B4552D' },
      handler: resolve,
      modal: { ondismiss: () => reject(new Error('the payment window was closed.')) }
    });

    checkout.on('payment.failed', (response) => {
      reject(new Error(response?.error?.description || 'that payment did not go through.'));
    });
    checkout.open();
  });
}

async function confirmPayment(orderId, proof) {
  const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/paid`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(proof)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'we could not confirm that payment.');
  return data;
}

function announce(message) {
  els.srStatus.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    els.srStatus.textContent = message;
  }, 40);
}

/* ---------- events ---------- */

for (const input of $$('input[name="mode"]', els.checkout)) {
  input.addEventListener('change', syncMode);
}

for (const input of $$('input[name="payment"]', els.checkout)) {
  input.addEventListener('change', syncPayment);
}

els.cartOpen.addEventListener('click', openCart);
els.cartClose.addEventListener('click', () => els.cart.close());
els.cart.addEventListener('click', (event) => {
  if (event.target === els.cart) els.cart.close();
});
els.cart.addEventListener('close', () => {
  if (state.showingSuccess) resetAfterSuccess();
});

els.browseMenu.addEventListener('click', () => {
  els.cart.close();
  $('#menu').scrollIntoView({ block: 'start' });
});

els.orderDone.addEventListener('click', () => {
  els.cart.close();
  $('#menu').scrollIntoView({ block: 'start' });
});

els.cartLines.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const line = button.closest('.line');
  if (!line) return;

  if (button.classList.contains('line__remove')) {
    removeLine(line.dataset.key);
    return;
  }

  const delta = Number(button.dataset.delta);
  if (delta) changeQty(line.dataset.key, delta);
});

els.optionsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!state.optionItem) return;

  const item = state.optionItem;
  const button = state.optionButton;
  addToCart(item, readOptions(item), button);
  els.options.close();
});
els.optionsClose.addEventListener('click', () => els.options.close());
els.optionsCancel.addEventListener('click', () => els.options.close());
els.options.addEventListener('click', (event) => {
  if (event.target === els.options) els.options.close();
});
els.options.addEventListener('close', () => {
  state.optionItem = null;
  state.optionButton = null;
});

els.checkout.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.submitting) return;

  els.formError.hidden = true;
  if (!els.checkout.reportValidity() || state.cart.size === 0) return;

  const form = new FormData(els.checkout);
  const mode = getMode();
  const payload = {
    mode,
    items: [...state.cart.values()].map(({ item, qty, selected }) => ({ id: item.id, qty, options: selected })),
    customer: { name: form.get('name'), phone: form.get('phone') },
    address: mode === 'delivery' ? form.get('address') : '',
    instructions: mode === 'delivery' ? form.get('instructions') : '',
    payment: getPayment(),
    time: form.get('time'),
    notes: form.get('notes')
  };

  setSubmitting(true);

  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'We could not place that order. Please try again.');

    if (data.razorpay) {
      try {
        const proof = await collectPayment(data, { name: form.get('name'), phone: form.get('phone') });
        await confirmPayment(data.id, proof);
        data.paymentStatus = 'paid';
      } catch (paymentError) {
        data.paymentStatus = 'unpaid';
        data.paymentError = paymentError.message;
      }
    }

    showSuccess(data);
  } catch (error) {
    showFormError(
      error instanceof TypeError
        ? 'We could not reach the counter. Check your connection and try again.'
        : error.message
    );
  } finally {
    setSubmitting(false);
  }
});

/* ---------- scroll + motion ---------- */

let heroHeight = 0;
let scrollTicking = false;

function measureHero() {
  heroHeight = els.hero.offsetHeight;
}

function paintScroll() {
  scrollTicking = false;
  els.header.classList.toggle('is-scrolled', window.scrollY > 16);

  if (reduceMotion.matches) return;

  const span = Math.max(1, heroHeight - window.innerHeight * 0.25);
  const progress = Math.min(1, Math.max(0, window.scrollY / span));
  els.hero.style.setProperty('--scroll', progress.toFixed(4));
}

function queueScroll() {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(paintScroll);
}

measureHero();
paintScroll();
window.addEventListener('scroll', queueScroll, { passive: true });
window.addEventListener('resize', () => {
  measureHero();
  paintScroll();
});
window.addEventListener('load', () => {
  measureHero();
  paintScroll();
}, { once: true });

if (!reduceMotion.matches && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
  let tiltFrame = 0;
  let tiltX = 0;
  let tiltY = 0;

  els.hero.addEventListener('pointermove', (event) => {
    const rect = els.hero.getBoundingClientRect();
    tiltX = ((event.clientX - rect.left) / rect.width - 0.5) * 8;
    tiltY = ((event.clientY - rect.top) / rect.height - 0.5) * -6;

    if (!tiltFrame) {
      tiltFrame = requestAnimationFrame(() => {
        tiltFrame = 0;
        els.hero.style.setProperty('--tx', tiltX.toFixed(2));
        els.hero.style.setProperty('--ty', tiltY.toFixed(2));
      });
    }
  });

  els.hero.addEventListener('pointerleave', () => {
    els.hero.style.setProperty('--tx', '0');
    els.hero.style.setProperty('--ty', '0');
  });
}

const reveals = $$('.reveal');
if (reduceMotion.matches || !('IntersectionObserver' in window)) {
  reveals.forEach((element) => element.classList.add('is-in'));
} else {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
  );
  reveals.forEach((element) => observer.observe(element));
}

/* ---------- account ---------- */

function setUser(user) {
  state.user = user;
  els.accountLabel.textContent = user ? user.name.split(' ')[0] : 'Sign in';
  els.accountOpen.setAttribute('aria-label', user ? `Account for ${user.name}` : 'Sign in or create an account');
  els.authSignedOut.hidden = Boolean(user);
  els.authSignedIn.hidden = !user;

  if (user) {
    els.authName.textContent = user.name;
    els.authEmail.textContent = user.email;
  }
}

async function refreshAccount() {
  try {
    const response = await fetch('/api/auth/me', { headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!response.ok) return setUser(null);
    const data = await response.json();
    setUser(data.user ?? null);
  } catch {
    setUser(null);
  }
}

function showAuthTab(mode) {
  const signup = mode === 'signup';
  els.tabLogin.classList.toggle('is-active', !signup);
  els.tabSignup.classList.toggle('is-active', signup);
  els.tabLogin.setAttribute('aria-selected', String(!signup));
  els.tabSignup.setAttribute('aria-selected', String(signup));
  els.loginForm.hidden = signup;
  els.signupForm.hidden = !signup;
}

async function submitAuth(path, form, errorEl) {
  errorEl.hidden = true;
  if (!form.reportValidity()) return;

  const button = $('button[type="submit"]', form);
  button.disabled = true;

  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'That did not work. Please try again.');

    setUser(data.user);
    form.reset();
    announce(`Signed in as ${data.user.name}.`);
    els.account.close();
  } catch (error) {
    errorEl.textContent = error instanceof TypeError
      ? 'We could not reach the shop. Check your connection and try again.'
      : error.message;
    errorEl.hidden = false;
  } finally {
    button.disabled = false;
  }
}

els.accountOpen.addEventListener('click', () => {
  if (!els.account.open) els.account.showModal();
});
els.accountClose.addEventListener('click', () => els.account.close());
els.account.addEventListener('click', (event) => {
  if (event.target === els.account) els.account.close();
});
els.tabLogin.addEventListener('click', () => showAuthTab('login'));
els.tabSignup.addEventListener('click', () => showAuthTab('signup'));
els.loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuth('/api/auth/login', els.loginForm, els.loginError);
});
els.signupForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuth('/api/auth/signup', els.signupForm, els.signupError);
});
els.authSignout.addEventListener('click', async () => {
  els.authSignout.disabled = true;
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    announce('Signed out.');
  } finally {
    els.authSignout.disabled = false;
  }
});

/* ---------- start ---------- */

updateCartCount();
syncMode();
loadMenu();
refreshAccount();
