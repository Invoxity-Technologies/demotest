// Cart maths. Contains a deliberate bug for Controxity to find and fix:
// total() crashes when the cart has no items (items is undefined).
function total(cart) {
  const items = cart && Array.isArray(cart.items) ? cart.items : [];
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

function applyCoupon(amount, coupon) {
  if (coupon === "HALF") return amount / 2;
  return amount;
}

module.exports = { total, applyCoupon };
