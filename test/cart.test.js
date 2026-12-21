const test = require("node:test");
const assert = require("node:assert");
const { total, applyCoupon } = require("../cart");

test("total adds price times quantity", () => {
  assert.strictEqual(total({ items: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }] }), 25);
});

test("HALF coupon halves the amount", () => {
  assert.strictEqual(applyCoupon(40, "HALF"), 20);
});

test("unknown coupon changes nothing", () => {
  assert.strictEqual(applyCoupon(40, "NOPE"), 40);
});
