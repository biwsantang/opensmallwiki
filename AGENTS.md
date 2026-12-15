# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

## Linting and formatting

- Run `npm run format` to format TypeScript and JavaScript with Oxfmt.
- Before finishing, run `npm run lint -- --deny-warnings --format=agent`
  and `npm run format:check`.
