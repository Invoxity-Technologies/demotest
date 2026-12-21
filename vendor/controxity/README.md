# Controxity for Node.js

Tells Controxity when your server has a problem, so it can be explained and fixed. About five minutes to set up.

## 1. Get a key

In Controxity, open your app and press **Get a key** (later: **Where it runs**). Keep it in an environment variable, such as `CONTROXITY_KEY`. It belongs on your server only.

## 2. Install

```
npm install controxity
```

## 3. Start it, as early as you can

```js
const controxity = require("controxity");   // or: import controxity from "controxity"

controxity.init({ key: process.env.CONTROXITY_KEY, url: "https://your-controxity", version: "1.4.2" });
```

## 4. Connect your framework

**Don't skip this.** Frameworks catch your routes' errors and answer with a 500, so Controxity never sees them without this line.

| You use | Add |
|---|---|
| Express | `app.use(controxity.express());` after your routes |
| NestJS | `controxity.nest(app);` after `NestFactory.create` |
| Fastify | `controxity.fastify(app);` before your routes |
| Anything else | `controxity.captureError(error)` in your error handler |

**Already have your own catch-all error handler or filter?** Then the line above may never run: add `controxity.captureError(error);` where your handler deals with a 500. That's all it needs.

Your error pages don't change. A 4xx is the visitor's mistake, so it isn't reported.

**TypeScript:** to see your `.ts` files instead of the compiled ones, set `"sourceMap": true` in `tsconfig.json` and start your app with `node --enable-source-maps dist/main.js`. The flag matters: your imports load before `init()` runs.

## 5. Check it works

```js
console.log(await controxity.check());   // { ok: true, why: "Connected to ..." }
```

It says what's wrong if the key is refused or Controxity can't be reached. Then make one route throw, and the error appears on **Problems** within a minute.

## Also useful

```js
controxity.captureError(error, { where: "orders" });  // an error you caught
controxity.health("database", false, "high");         // raises a finding; health("database", true) clears it
controxity.event("payment_failed");                   // counts it
await controxity.report({ title: "Booking failed", what });  // what a person told you
await controxity.problems();                          // where your errors stand: open, fixed in which version (and where it runs), came back
const r = (await controxity.rollouts()).find((x) => x.platform === "android");  // phones in stages: the share that gets the update
controxity.inRollout(r, installId) ? serve(r.version) : serve(r.previous);       // the same phone, the same answer each time
controxity.verifyUpdate(rawBody, req.headers["x-controxity-signature"], secret);  // a post Controxity sent you (problem updates) is really from it
controxity.clientVersion("android", req.headers["x-app-version"]);  // a phone on that version talked to your server: Controxity sees a fix reach phones, not only crashes
// Phone apps: say which store build it is too, so Controxity knows by itself when a change needs a new store build,
// holds over-the-air updates until phones have it, and tells you (Expo: Application.nativeApplicationVersion, Updates.runtimeVersion).
controxity.clientVersion("android", req.headers["x-app-version"], { native: req.headers["x-app-native"], runtime: req.headers["x-app-runtime"] });
await controxity.shutdown();                          // sends what's waiting, when the app stops
```

## For code written by agents (and people)

```js
controxity.captureError(error, { input: { cart } });       // with the shape of what failed: { cart: { items: "undefined" } }, never values
controxity.expect("total-not-negative", total >= 0);        // what must hold: a broken one is a problem, nothing is thrown
if (controxity.flag("new-checkout", { id: user.id })) {}   // a switch: off until turned on in Controxity, off again by itself if it hurts
controxity.step("cart.loaded");                             // a step before an error (routes, fetch calls, events are noted by themselves)
```

Each is on by default and can be turned off in `init()`: `captureInput: false`, `breadcrumbs: false`. Guides: `/docs/repro`, `/docs/expect`, `/docs/flags`, `/docs/breadcrumbs` on your Controxity.

Phones and desktop apps: if your app sends crashes to your server, call `controxity.captureClient({ message, stack, version, component: "mobile", platform: "android" })` there (`platform`: android, ios, huawei, windows, mac, linux or web, so a fix says where it has to go). No key on the device, and no store update.

A crash that ends the process is saved to a small file in the system's temp folder, and sent when your app starts again.

## Is it up?

Once a minute, when there's nothing else to send, it sends a heartbeat. If they stop for 3 minutes, Controxity marks
this server **Down** on **Where it runs**, tells the people on the app, and tells them again when it's back up, with
how long it was down; each place shows how much of today and this week it was up. `shutdown()` says it's stopping on
purpose, so a planned stop isn't counted as an outage. For a server only: in a browser or a phone app, leave it out
(`heartbeat: false` turns it off).

## What it sends

An error's type and where it happened, the steps before it as codes, the shape of its input (key names and types, never values; `captureInput: false` turns it off), health codes and counts, and each switch's uses and errors as counts. Error messages, request values and user data stay on your server, except what you pass to `report`.

## If nothing shows up

- Look for a line starting `controxity:` in your server's log: it says what's wrong, once.
- Run `check()`.
- A route's error needs step 4.
- Signals are sent every minute, or at `shutdown()`.

It never throws into your app. If Controxity can't be reached, signals wait for the next send.

## Command line: deploy, helper, release and init

`cli.js` (also served by your Controxity at `/sdk/cli.js`): `init` writes a first `controxity.yml` (with its deploy command) and an `AGENTS.md` guide; `deploy` puts a commit live exactly as committed, from a clean copy of it, with a health check and a way back; `helper install --place "NAME"` sets up the helper that deploys when someone asks in Controxity; `release` tells Controxity what a release is and sends its source maps, from CI. See `/docs/deploy` and `/docs/release`.
