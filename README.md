# Almirah

A private, self-hosted app where a family keeps the important parts of its life in one place, and can ask questions about them.

It is built one Area at a time. **Money** is first: spending, bills, and what the family owns and owes, filled in from the emails banks already send. **Health** is next: reports, medical history, medicines and trends. A **Home** Area may follow.

The first version, the money Area, is designed and being built.

- **New here?** Read [Almirah in plain words](docs/OVERVIEW.md).
- **What it does, in detail:** the [specs](docs/spec/README.md).
- **How it fits together:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **Why each choice was made:** the decision records in [`docs/adr/`](docs/adr/).
- **The words it uses:** [`GLOSSARY.md`](GLOSSARY.md).

## Run it

```sh
docker compose up -d      # then open http://localhost:8080
```

## Work on it

Needs Node 24 (Node 22.18 or later also works) and pnpm, which `corepack enable` provides.

```sh
pnpm install
pnpm build                # the web app, into apps/client/dist
CLIENT_DIR=apps/client/dist pnpm start
pnpm check                # what CI runs: type checks, tests, the import rule, the secrets scan
```

## Licence

[AGPL-3.0](LICENSE).
