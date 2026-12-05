# Noct Synaxis

Synaxis is Noct-Tech's multi-agent orchestration engine. It runs multi-agent workflows with predictable limits, isolated task context, and a receipt that shows what ran and what it cost. Use it for independent research and for workflows where later tasks depend on earlier evidence.

This repository is the master copy of the engine. The Hive (`joeking6989/the_hive_noct_tech`) installs a packed copy built from here.

## Status

- **Version:** 0.1.1 release candidate, private.
- **Built:** checkpoints CP00 to CP16 of the [build guide](blueprints/SYNAXIS_STEP_BY_STEP_BUILD_BLUEPRINT_v0.1.md). The Hive uses the engine for shadow plans and for the mission status report trial.
- **Next:** running real Hive missions on Synaxis (the rest of CP15), the commercial Hive (CP17), and CP18 and CP19.

## Try it

Run these from this folder with Node.js 22 or later.

```sh
npm ci
npm run typecheck
npm run test:coverage
npm run build
node examples/research-fanout.mjs
node examples/build-pipeline.mjs
```

The examples use local fixtures. They need no model account or credentials. Each prints its outcome, findings and run metrics.

## Use it from a host application

Create an archive with `npm pack`, then install that archive in an ESM application. Import `runProgram` and the TypeScript contracts from `@noct-tech/synaxis`. The host supplies its worker, approval, control, screening, storage and trace adapters. It can also supply planning and verification adapters for revisions and evidence recovery.

## Releasing to the Hive (internal)

1. Change the engine here, in a pull request that passes the checks.
2. Raise the version in `package.json` and add a `CHANGELOG.md` entry.
3. Run `npm pack` and copy the archive into the Hive's `vendor/synaxis/` folder.
4. Point the Hive's `package.json` at the new archive and run `npm install` so the lockfile records its integrity.

## Project documents

- [Master blueprint v0.1](blueprints/SYNAXIS_MASTER_BLUEPRINT_v0.1.md)
- [Step-by-step build guide v0.1](blueprints/SYNAXIS_STEP_BY_STEP_BUILD_BLUEPRINT_v0.1.md)

The blueprints describe the engine and its Hive integration. Hive file paths in them, such as `src/lib/synaxis/`, refer to the Hive repository.

## Licensing

Synaxis is source-available under the [PolyForm Noncommercial License 1.0.0](../LICENSE), with the [required notice](../NOTICE). Commercial use needs a paid licence; enquiries go to contact@noct-tech.com.au. Customers of the commercial Hive use Synaxis under its commercial terms. Public release awaits licence review.
