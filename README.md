# Noct Synaxis

Synaxis runs multi-agent workflows with predictable limits, isolated task context, and a receipt that shows what ran and what it cost. Use it for independent research and for workflows where later tasks depend on earlier evidence.

## Try the release candidate

From this folder, run with Node.js 22 or later.

```sh
npm ci
npm run build
npm run test:coverage
node examples/research-fanout.mjs
node examples/build-pipeline.mjs
```

The examples use local fixtures. They require no model account or credentials. Each prints its outcome, findings, and run metrics.

## Use it from a host application

Create a local archive with `npm pack`, then install that archive in an ESM application. Import `runProgram` and the TypeScript contracts from `@noct-tech/synaxis`. The host supplies its worker, approval, control, screening, storage, and trace adapters. It can also supply planning and verification adapters for revisions and evidence recovery.

## Licensing

This private release candidate includes the [PolyForm Noncommercial License 1.0.0](LICENSE) and the [required notice](NOTICE). Commercial licensing enquiries go to contact@noct-tech.com.au. Public release awaits licence review.
