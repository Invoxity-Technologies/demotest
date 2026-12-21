# demotest

A tiny Express shop API used to test Controxity.

- `npm install`, then `npm start` (port 3000)
- `npm test` runs the tests with Node's built-in test runner (Node 18+)
- `POST /checkout` with `{}` crashes in `cart.js` (`total` reads `items` of undefined): a real bug for Controxity's fixer.
- `GET /controxity-test` throws on purpose, for Controxity's setup check.
