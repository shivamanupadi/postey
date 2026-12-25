# Contributing to Postey

Thanks for helping. Issues and pull requests are welcome.

## Before you start

- **Bugs:** open an issue with steps to reproduce and your Postey version.
- **Features:** open an issue first so we can agree on it before you write code.
  Postey stays small on purpose; read the
  [design principles](README.md#design-principles). Proposals for newsletters,
  audiences or campaigns will likely be declined.
- **Security issues:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Bun and Node 20 or newer.

```sh
bun install
bun run --cwd apps/platform/api db:migrate:local   # create the local D1 schema
bun run dev                                         # every app via Turborepo
```

The dashboard runs at http://localhost:6012. The README's
[Local development](README.md#local-development) section lists every port and
how to send test mail to the inbound Worker.

## Making a change

- Keep a pull request to one change. Small ones get reviewed faster.
- Follow the style around you. `bun run format` runs Prettier.
- Database migrations only add: no dropping or renaming columns or tables. An
  update runs migrations before the new Workers deploy, so the running version
  has to keep working on the new schema.
- Add a line under `Unreleased` in [CHANGELOG.md](CHANGELOG.md) for anything
  users will notice. Write it in plain words, from the user's side.

## Before you open the pull request

```sh
bun run type-check
bun run test
bun run build
```

CI runs the same checks, plus `bun audit`, on every pull request, and they must
pass before a merge.

## Releases

The maintainer publishes releases to postey.app; contributors don't need to.
Merged changes go out in the next release.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
