# Contributing

Thank you for helping. Small, clear changes are the easiest to accept.

## Set up

```sh
npm ci
npm run demo          # a separate copy with invented data on port 4829
```

## Before you send a change

```sh
npm run check         # style, types, guides, private data and all tests
npm run build
npm run test:browser  # needs Chrome, Edge or Chromium
```

- Read [How it is built](docs/ARCHITECTURE.md), above all _Rules the code must keep_.
- Add a test for every bug and every new action.
- Tests never use the internet or a real account. Use an imitation of the network.
- Texts on the screen are short, plain and honest. Never show a practice result as a real one, and never a missing number as zero.
- Do not add a paid service, tracking, or a dependency without a good reason.
- For a new network, use its official interface and link to the page you read. Until somebody tried it with a real account, say so.
- Never put keys, passwords, real posts or real names in code, tests, pictures or issues.

By sending a change you agree that it is published under the licence of this project, AGPL-3.0-or-later.
