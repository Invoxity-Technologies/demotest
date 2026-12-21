const controxity = require("./vendor/controxity");

controxity.init({
  key: process.env.CONTROXITY_KEY || "",
  url: process.env.CONTROXITY_URL || "",
  version: process.env.CONTROXITY_VERSION || "",
});

const express = require("express");
const { total, applyCoupon } = require("./cart");

const app = express();
app.use(express.json());

app.get("/health", (req, res) => res.json({ ok: true }));

// POST /checkout with {"items":[{"price":10,"qty":2}],"coupon":"HALF"}
// Sending {} makes total() throw: the bug Controxity should catch.
app.post("/checkout", (req, res) => {
  const amount = applyCoupon(total(req.body), req.body.coupon);
  res.json({ amount });
});

// Fails on purpose, for Controxity's "send a test error" step.
app.get("/controxity-test", () => {
  throw new Error("Controxity test");
});

// After all routes, so errors they throw are reported.
app.use(controxity.express());

const port = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(port, () => console.log(`demotest listening on ${port}`));
}

module.exports = app;
