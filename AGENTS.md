# demotest: a guide for coding agents

Tiny Express shop API for testing Controxity

Read this before changing code here. Controxity's fixer reads it first, and so do other coding agents.

## Layout

- `test/`: tests

## Running it

- Install: `npm install`
- Test: `npm test`

## Rules

- Fix the cause, not the symptom. Keep a change as small as the fix needs.
- Write a test that fails without your change and passes with it, next to the tests already here.
- Don't change how the code is checked or shipped (`controxity.yml`, CI files, Dockerfiles), keys or secrets.
- Leave anything listed under `protected` in `controxity.yml` as it is.

<!-- Written by controxity init. Edit it: say how the code is laid out, what's easy to break, and what never to touch. -->
