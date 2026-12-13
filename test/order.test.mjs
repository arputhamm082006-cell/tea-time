import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  buildOrder,
  hashPassword,
  makeSessionToken,
  passwordMatches,
  readSessionUser,
  STATUS_FLOW,
  verifyRazorpaySignature
} from '../server.mjs';

const valid = {
  mode: 'pickup',
  items: [{ id: 'flat-white', qty: 2 }],
  customer: { name: 'Ada Lovelace', phone: '(555) 123-4567' },
  time: 'asap'
};

test('prices the order from the menu, not from the client', () => {
  const order = buildOrder({
    ...valid,
    items: [{ id: 'flat-white', qty: 2, price: 1, name: 'Free coffee' }]
  });

  assert.equal(order.subtotal, 38000);
  assert.equal(order.tax, 1900);
  assert.equal(order.deliveryFee, 0);
  assert.equal(order.total, 39900);
  assert.deepEqual(order.items, [
    { id: 'flat-white', name: 'Flat White', price: 19000, qty: 2, options: [] }
  ]);
});

test('prices size, milk, and extra shots from the menu', () => {
  const order = buildOrder({
    ...valid,
    items: [
      {
        id: 'flat-white',
        qty: 1,
        options: { size: 'large', milk: 'oat', shots: 1 }
      }
    ]
  });

  assert.equal(order.items[0].price, 30000);
  assert.equal(order.subtotal, 30000);
  assert.equal(order.tax, 1500);
  assert.equal(order.total, 31500);
  assert.deepEqual(order.items[0].options, ['Large', 'Oat milk', '1 extra shot']);
});

test('defaults options and labels only what changed', () => {
  const order = buildOrder({
    ...valid,
    items: [
      { id: 'masala-chai', qty: 1 },
      { id: 'espresso', qty: 1, options: { milk: 'whole', shots: 2 } }
    ]
  });

  assert.equal(order.items[0].price, 15000);
  assert.deepEqual(order.items[0].options, []);
  assert.equal(order.items[1].price, 20000);
  assert.deepEqual(order.items[1].options, ['Whole milk', '2 extra shots']);
  assert.equal(order.subtotal, 35000);
});

test('allows the same drink with different options', () => {
  const order = buildOrder({
    ...valid,
    items: [
      { id: 'flat-white', qty: 1 },
      { id: 'flat-white', qty: 1, options: { size: 'large' } }
    ]
  });

  assert.equal(order.items.length, 2);
  assert.equal(order.subtotal, 42000);
});

test('rejects options a drink does not offer or a bad shot count', () => {
  const bad = (options) =>
    buildOrder({ ...valid, items: [{ id: 'flat-white', qty: 1, options }] });

  assert.throws(
    () => buildOrder({ ...valid, items: [{ id: 'butter-croissant', qty: 1, options: { size: 'large' } }] }),
    /does not come with/
  );
  assert.throws(() => bad({ milk: 'goat' }), /not available/);
  assert.throws(() => bad({ size: 'huge' }), /not available/);
  assert.throws(() => bad({ shots: 3 }), /between 0 and 2/);
  assert.throws(() => bad({ shots: 1.5 }), /between 0 and 2/);
  assert.throws(() => bad({ price: 1 }), /does not come with/);
  assert.throws(() => bad('large'), /not valid/);
  assert.throws(() => bad([]), /not valid/);
});

test('rounds GST on a single cheap item', () => {
  const order = buildOrder({ ...valid, items: [{ id: 'sea-salt-cookie', qty: 1 }] });
  assert.equal(order.subtotal, 9000);
  assert.equal(order.tax, 450);
  assert.equal(order.total, 9450);
});

test('adds the delivery fee and keeps the address', () => {
  const order = buildOrder({
    ...valid,
    mode: 'delivery',
    address: '42 Church Street, Bengaluru 560001',
    items: [{ id: 'flat-white', qty: 2 }]
  });

  assert.equal(order.mode, 'delivery');
  assert.equal(order.address, '42 Church Street, Bengaluru 560001');
  assert.equal(order.deliveryFee, 4900);
  assert.equal(order.total, 44800);
});

test('requires a delivery address, but ignores one on pickup', () => {
  assert.throws(
    () => buildOrder({ ...valid, mode: 'delivery', address: 'short' }),
    /delivery address/
  );

  const pickup = buildOrder({ ...valid, address: '42 Church Street, Bengaluru 560001' });
  assert.equal(pickup.address, '');
  assert.equal(pickup.deliveryFee, 0);
});

test('requires a valid fulfilment mode and time slot', () => {
  assert.throws(() => buildOrder({ ...valid, mode: 'drone' }), /pickup or delivery/);
  assert.throws(() => buildOrder({ ...valid, time: 'tomorrow' }), /choose a time/);
});

test('rejects unknown items', () => {
  assert.throws(() => buildOrder({ ...valid, items: [{ id: 'free-coffee', qty: 1 }] }), /menu/);
});

test('rejects duplicate lines and bad quantities', () => {
  assert.throws(
    () => buildOrder({ ...valid, items: [{ id: 'cortado', qty: 1 }, { id: 'cortado', qty: 1 }] }),
    /already in the cart/
  );
  assert.throws(() => buildOrder({ ...valid, items: [{ id: 'cortado', qty: 0 }] }), /Quantities/);
  assert.throws(() => buildOrder({ ...valid, items: [{ id: 'cortado', qty: 1.5 }] }), /Quantities/);
  assert.throws(() => buildOrder({ ...valid, items: [{ id: 'cortado', qty: 11 }] }), /Quantities/);
});

test('caps the total quantity across lines', () => {
  assert.throws(
    () =>
      buildOrder({
        ...valid,
        items: [
          { id: 'espresso', qty: 10 },
          { id: 'cortado', qty: 10 },
          { id: 'mocha', qty: 1 }
        ]
      }),
    /20 items/
  );
});

test('requires a name and phone number', () => {
  assert.throws(() => buildOrder({ ...valid, customer: { name: ' ', phone: '(555) 123-4567' } }), /name/);
  assert.throws(() => buildOrder({ ...valid, customer: { name: 'Ada Lovelace', phone: 'call me' } }), /phone/);
});

test('caps notes and fills in the order envelope', () => {
  const order = buildOrder({ ...valid, notes: 'x'.repeat(300) });
  assert.equal(order.notes.length, 200);
  assert.match(order.id, /^CS-[A-Z0-9]{6}$/);
  assert.equal(order.status, 'new');
  assert.equal(order.timeSlotLabel, 'As soon as possible');
  assert.ok(!Number.isNaN(Date.parse(order.createdAt)));
});

test('stores delivery instructions and defaults to paying later', () => {
  const order = buildOrder({
    ...valid,
    mode: 'delivery',
    address: '42 Church Street, Bengaluru 560001',
    instructions: '  Ring twice, gate code 4411  ',
    items: [{ id: 'flat-white', qty: 1 }]
  });

  assert.equal(order.instructions, 'Ring twice, gate code 4411');
  assert.equal(order.notes, '');
  assert.equal(order.payment, 'later');
  assert.equal(order.paymentStatus, 'later');
  assert.deepEqual(order.statusHistory.map((entry) => entry.status), ['new']);
});

test('caps instructions and marks online payments as pending', () => {
  const order = buildOrder({
    ...valid,
    mode: 'delivery',
    address: '42 Church Street, Bengaluru 560001',
    instructions: 'x'.repeat(300),
    payment: 'online',
    items: [{ id: 'cortado', qty: 1 }]
  });

  assert.equal(order.instructions.length, 240);
  assert.equal(order.payment, 'online');
  assert.equal(order.paymentStatus, 'pending');
});

test('any unknown payment value falls back to paying later', () => {
  const order = buildOrder({ ...valid, payment: 'card', items: [{ id: 'cortado', qty: 1 }] });
  assert.equal(order.payment, 'later');
});

test('has a status flow for pickup and delivery', () => {
  assert.deepEqual(STATUS_FLOW.pickup.map((step) => step.id), ['new', 'preparing', 'ready', 'completed', 'cancelled']);
  assert.deepEqual(STATUS_FLOW.delivery.map((step) => step.id), ['new', 'preparing', 'out-for-delivery', 'delivered', 'cancelled']);
});

test('hashes passwords with a salt and never stores the plain text', () => {
  const first = hashPassword('coffee-time');
  const second = hashPassword('coffee-time');

  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
  assert.ok(!first.hash.includes('coffee-time'));
  assert.ok(passwordMatches(first, 'coffee-time'));
  assert.ok(!passwordMatches(first, 'coffee-tim'));
  assert.ok(!passwordMatches(first, ''));
  assert.ok(!passwordMatches({}, 'coffee-time'));
});

test('signs session tokens so they cannot be edited or replayed after expiry', () => {
  const token = makeSessionToken('ada@example.com');
  assert.equal(token.split('.').length, 3);
  assert.ok(token.includes(Buffer.from('ada@example.com').toString('base64url')));

  const [encoded, expires, signature] = token.split('.');
  assert.equal(readSessionUser(`${encoded}.${expires}.${signature.slice(0, -2)}xy`), null);
  assert.equal(readSessionUser(`${Buffer.from('eve@example.com').toString('base64url')}.${expires}.${signature}`), null);
  assert.equal(readSessionUser(makeSessionToken('ada@example.com', Date.now() - 40 * 24 * 60 * 60 * 1000)), null);
  assert.equal(readSessionUser('not-a-token'), null);
  assert.equal(readSessionUser(undefined), null);
});

test('verifies a Razorpay signature with the server secret only', () => {
  const secret = 'rzp_test_secret';
  const orderId = 'order_ABC123';
  const paymentId = 'pay_XYZ789';
  const good = createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

  assert.ok(verifyRazorpaySignature({ orderId, paymentId, signature: good }, secret));
  assert.ok(!verifyRazorpaySignature({ orderId, paymentId, signature: good }, 'wrong-secret'));
  assert.ok(!verifyRazorpaySignature({ orderId: 'order_OTHER', paymentId, signature: good }, secret));
  assert.ok(!verifyRazorpaySignature({ orderId, paymentId, signature: '' }, secret));
  assert.ok(!verifyRazorpaySignature({ orderId, paymentId, signature: good }, ''));
});
