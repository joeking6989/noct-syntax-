# Noct Synaxis

Run multi-agent AI workflows you can predict, limit and audit.

Synaxis is a TypeScript engine for teams of AI agents. You describe the work as phases of tasks; Synaxis matches each task to a worker, runs independent tasks in parallel, passes evidence forward to tasks that depend on it, and stops a run before it drifts or overspends.

- **Hard limits.** Budgets cap tasks, parallelism, nesting depth, revisions and spend for every run.
- **Isolated context.** Each task sees only the evidence it is given.
- **A receipt for every run.** Every attempt records its worker, start and finish time, cost and outcome; every failed task records a reason code.
- **Bring your own models.** You connect your models and services through typed adapters.
- **Zero runtime dependencies.** TypeScript, ES modules, Node.js 22 or later.

## Install

```sh
npm install @noct-tech/synaxis
```

Licence terms apply — non-commercial use is free; commercial use needs the AUD $49 licence (see Licensing below). A packaged tarball is also available from the Noct store: https://noct-store.onrender.com/

## Quick start

The `examples/` folder runs without any model account or credentials:

```sh
node examples/research-fanout.mjs
node examples/build-pipeline.mjs
node examples/budget-stop.mjs
```

In your own application, import `runProgram` and supply the adapters:

```js
import { DEFAULT_LIMITS, Matcher, runProgram } from '@noct-tech/synaxis';

const result = await runProgram({
  program,                 // phases and tasks to run
  matcher: new Matcher(workers),
  limits: DEFAULT_LIMITS,  // or your own, up to PRODUCT_CEILING
  knownTools: new Set(),
  runBudget: 5,            // the most this run may spend
  ports: {
    worker,                // calls your AI model for one task
    approval,              // asks a human when a task needs sign-off
    control,               // lets you pause or stop a run
    screen,                // checks evidence before other tasks can use it
    trackRecords,          // stores each worker's track record
    trace,                 // receives events for logging and tracing
    now: Date.now,
  },
});

console.log(result.status, result.metrics);
```

`examples/demo-host.mjs` shows a complete host with every adapter filled in. The TypeScript types in `dist/index.d.ts` document each adapter.

## See a run stop on its budget

`examples/budget-stop.mjs` gives a run a budget of 100 cents for five drafting tasks estimated at 30 cents each. The host's approval adapter refuses every request to go over. This is the output from a fresh install of the packed SDK on Node.js 22:

```text
Run status: PAUSED
Budget: 100 cents. Each task estimated: 30 cents.

Tasks:
  summary   DONE         cost  30
  findings  DONE         cost  30
  risks     DONE         cost  30
  plan      NOT_STARTED  cost   0  BUDGET_DENIED: Not approved: Task "plan" needs 30; that is 20 over the run budget.
  appendix  SKIPPED      cost   0  DEPENDENCY_NOT_DONE: "plan" did not finish, so this task could not start.

Receipts (one per attempt that ran):
  summary   worker writer  attempt 1  DONE  cost 30  0 ms
  findings  worker writer  attempt 1  DONE  cost 30  0 ms
  risks     worker writer  attempt 1  DONE  cost 30  0 ms

Over-budget requests refused by the host: 1
Total spent: 90 cents of 100.
```

The fourth task is refused before it starts, so its model call never happens and is never paid for. The task that depends on it is skipped with its own reason code. The run ends `PAUSED` instead of overspending.

**What the budget can and cannot cap.** Synaxis caps and records the costs that your worker adapter reports. It holds back a task's estimate before the task starts and charges the reported cost when it finishes. It cannot see provider charges your adapter does not report, such as a retry inside your own model client. Report the real cost from each call, and set estimates no lower than the most a task can cost.

## What a run returns

`runProgram` returns the run status (`COMPLETED`, `FAILED`, `PAUSED`, `STOPPED` or `REJECTED`), the outcome of every task (with a reason code when it fails), each attempt's receipt, any revisions, the budget summary, and run metrics.

## Licensing

- **Non-commercial use is free** under the PolyForm Noncommercial License 1.0.0 (see `LICENSE` and `NOTICE`).
- **Commercial use needs a commercial licence**: AUD $49, one-off, for your whole organisation, from https://noct-store.onrender.com/

Product page: https://noct-tech.com.au/synaxis/
Questions: contact@noct-tech.com.au
