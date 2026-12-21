const test = require("node:test");
const assert = require("node:assert");
const { total, applyCoupon } = require("../cart");

test("total adds price times quantity", () => {
  assert.strictEqual(total({ items: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }] }), 25);
});

test("total of a cart with no items is 0", () => {
  assert.strictEqual(total({}), 0);
  assert.strictEqual(total(undefined), 0);
});

test("HALF coupon halves the amount", () => {
  assert.strictEqual(applyCoupon(40, "HALF"), 20);
});

test("server loads with Controxity wired in and no key set", () => {
  const app = require("../server");
  assert.strictEqual(typeof app.use, "function");
});

test("unknown coupon changes nothing", () => {
  assert.strictEqual(applyCoupon(40, "NOPE"), 40);
});
