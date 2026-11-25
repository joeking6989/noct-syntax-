# Noct Synaxis — Step-by-Step Build Blueprint v0.1

**Status:** APPROVED by Joe, 23 November 2026. CP00–CP16 are built and merged into the Hive (pull requests #295–#311), with review fixes in engine 0.1.1. CP15 so far covers one mission type, the mission status report. CP17 waits on the Vespiary build.
**Source of truth:** `SYNAXIS_MASTER_BLUEPRINT_v0.1.md`
**Rule:** one checkpoint at a time. Each one is its own pull request, on its own `hive/synaxis-cpNN` branch. Build stops after each checkpoint for Joe's approval. No mocks pretending to be real, no fake results, no deploy without Joe.

Every checkpoint passes these before it is offered for approval:

```
npm run lint                 # TypeScript check of the whole Hive
npm test                     # every Hive test, old and new
npm run build                # client and server build
npx tsc -p packages/synaxis  # strict check of the engine on its own (from CP01)
```

The checkpoint's pull request lists each command's real output, and the ledger gets an entry (`docs/HIVE_MASTER_EXECUTION_LEDGER.md`).

---

## Phase A — the engine (`packages/synaxis/`, no Hive code, no provider code)

### CP00 — Blueprint approval
- **Do:** Joe reads both blueprints and answers the open decisions (master section 14).
- **Done when:** Joe approves, or approves with changes that are then written into v0.2.

### CP01 — Package skeleton, core types and router
- **Build:**
  - `package.json` (`@noct-tech/synaxis`, no runtime dependencies) and a strict `tsconfig.json`;
  - `src/types.ts`: TaskNode, Phase, WorkflowProgram, Assignment, WorkerReport, EvidenceItem, BoardPost, RevisionRequest, ApprovalRequest, ControlSignal;
  - `src/ports.ts`: the Planner, Worker, Verifier, Approval, Control, Screen, TrackRecordStore and TraceSink interfaces;
  - `src/router.ts`: `routeTask(signals, thresholds)` returning the topology, width and reasons. All thresholds are named constants.
- **Tests (`packages/synaxis/test/router.test.ts`):**
  - a task that does not split → SINGLE;
  - a step-by-step task → SINGLE, or PIPELINE when the steps need different skills;
  - a single-agent estimate ≥ 0.45 with the same skills → SINGLE;
  - independent work → FANOUT with the right width;
  - more than 16 parallel parts → SWARM;
  - tool-heavy work → width halved;
  - bad input (NaN, negatives) → safe values.
- **Done when:** every case passes, and the reasons explain each decision in plain English.

### CP02 — Workflow program validator
- **Build:** `src/validate.ts`, `validateProgram(program, limits, knownTools)`. It returns `{ ok, errors[], warnings[] }`.
- **Checks:**
  - unique phase and node ids;
  - dependencies and `contextFrom` point only to existing nodes in the same or earlier phases;
  - no cycles inside a phase;
  - every tool is known;
  - limits on nodes per phase, total nodes and depth;
  - estimates are not negative, and phase caps are not above the run budget;
  - duplicate instructions are refused as fake parallelism;
  - a FANOUT or SWARM program in which every phase is one long chain gets a serial-collapse warning.
- **Tests:** one passing program, plus one test for each error and warning.
- **Done when:** an invalid program can never reach the runtime.

### CP03 — Matcher with track records
- **Build:**
  - `src/matcher.ts`: worker profiles; candidates must have all required skills, a high enough tier, and be enabled;
  - scoring is UCB: average success plus an exploration bonus, with an optional prior from probe tasks, and cost weight to break ties;
  - `record(workerId, skills, success)`;
  - `exportRecords()` / `importRecords()` for storage.
- **Tests:**
  - no candidate → `UNMATCHED`;
  - a disabled worker is never picked;
  - an untried worker gets explored;
  - a reliable worker wins over time (fixed sequence, no randomness);
  - the cost tie-break;
  - records survive export and import.
- **Done when:** every choice comes with a short reason ("chose X: 9/10 on skill Y").

### CP04 — Evidence board with the gathering gate
- **Build:** `src/board.ts`.
  - Posts go through the Screen port before they are stored; flagged posts are quarantined.
  - `readable(nodeId, phase)` hides posts from the same phase when that phase is blind.
  - Snapshots are kept for the receipt.
- **Tests:**
  - a blind phase cannot see its own phase's posts but can see earlier phases;
  - a non-blind phase sees everything;
  - a quarantined post is never shown and is logged;
  - posts are size-limited.
- **Done when:** a poisoned post can never reach another worker.

### CP05 — Budget ledger and approvals
- **Build:** `src/budget.ts`.
  - `reserve(phaseId, estimate)` reserves money before a node starts;
  - `commit(phaseId, reservationId, actual)` records the real cost after;
  - phase and run caps are enforced;
  - an over-cap reservation asks the Approval port to raise the cap;
  - a denied or missing answer is a refusal.
- **Tests:**
  - reserve and commit arithmetic, exact to the cent (whole minor units, no floating-point drift);
  - a phase cap and a run cap;
  - an approved raise;
  - a denied raise;
  - an approval port that throws counts as a denial.
- **Done when:** spending can never pass a cap without a recorded approval.

### CP06 — Runtime: phases, parallel nodes and isolated contexts
- **Build:** `src/runtime.ts`, `runProgram(program, ports, limits)`.
  - Phases run in order; ready nodes inside a phase run at the same time, up to the concurrency limit.
  - Each node: match a worker, reserve budget, get approval if flagged, build the isolated Assignment (only the `contextFrom` conclusions plus readable board posts), call the Worker port, screen the report, post it, commit the cost, record the learning.
  - Control is read before every node start; STOP keeps all finished work.
  - Conclusions are clipped to the limit.
- **Tests (fake ports with fixed answers, labelled as test doubles):**
  - dependency order holds;
  - independent nodes really overlap in time;
  - a worker receives only its routed context;
  - STOP halfway keeps finished nodes;
  - a worker that throws becomes FAILED without crashing the run;
  - the agent limit is enforced.
- **Done when:** a three-phase program runs end to end in tests, with a correct trace.

### CP07 — Revision channel
- **Build:** a REVISE report sends the node and the request to `planner.reviseNode`.
  - The new node is validated again, then rerun as attempt + 1, up to the per-node limit.
  - Every request is logged as a process signal.
- **Tests:**
  - one revision succeeds;
  - the limit is reached → FAILED;
  - a revision that breaks validation is refused.
- **Done when:** workers can fix bad briefs without restarting the run.

### CP08 — Integration gate and reopen
- **Build:** after the last phase, `verifier.integrate(goal, board)` checks the answer.
  - A fail with `reopen` asks `planner.reopen(problems)` for a new gather phase, which is validated, run, and checked again, up to the reopen limit.
  - The host can tell the verifier to use a different model tier or provider from the workers.
- **Tests:**
  - a pass on the first check;
  - a fail, a reopen, then a pass;
  - running out of reopens → FAILED with the problems listed;
  - a fail without reopen → FAILED.
- **Done when:** a wrong first answer can be recovered automatically.

### CP09 — Parallelism monitor, metrics and trace
- **Build:**
  - `src/metrics.ts`: width per phase, critical-path steps (the slowest node per dependency level, summed), total steps, revisions, reopens, spend per phase;
  - serial-collapse and fake-parallelism findings;
  - `src/trace.ts`: events with OpenTelemetry GenAI-compatible attribute names;
  - a `RunResult` receipt object.
- **Tests:** metrics are checked by hand against two worked examples; a collapsed run gets flagged.
- **Done when:** the receipt alone explains who did what, in what order, at what cost.

### CP10 — Engine release candidate
- **Build:**
  - `README.md` (product page, no internals);
  - `examples/` (a research fan-out, a build pipeline);
  - a `CHANGELOG`;
  - the public API in `src/index.ts`;
  - a 100% branch-coverage target on the validator, budget and board.
- **Done when:** the engine builds and tests on its own from its folder, with no Hive files present.

## Phase B — the Hive adapter (`src/lib/synaxis/`)

### CP11 — Hive ports, in shadow mode only
- **Build:**
  - `HiveSynaxisPorts.ts`:
    - the Planner port uses the Queen Bee model route (Gemini, per the Gemini-first rule) with a fixed JSON format;
    - the Worker port wraps the existing `CanonicalAutonomousMissionRunner` for one node, keeping the tool gateway, chain of command and Sentinel screen;
    - the Screen port uses `CanonicalSentinelScreen`;
    - the Approval port uses the Founder device-approval path;
    - the Control port uses `CanonicalMissionControl`;
  - register a `synaxis` module in `src/app/architecture/moduleManifest.ts`.
- **Shadow mode:** Synaxis only plans and validates real missions. Nothing is executed. The plan is saved next to the mission.
- **Tests:** the port contracts, a planner output that fails to parse is refused, and shadow mode never calls the Worker port.
- **Done when:** ten real missions have a saved shadow plan for Joe to look at.

### CP12 — Chain of command and nested lead runs
- **Founder note (23 Nov 2026):** the leads already have their own specialists. This checkpoint maps those existing sub-teams into Synaxis; it does not create new ones.
- **Build:**
  - the Hive roster becomes a matcher worker pool (leads and their existing specialists, with skills from their dossiers);
  - a lead's node can start a nested run for its own specialists (depth ≤ 2);
  - chain-of-command refusals still apply.
- **Tests:**
  - Queen Bee → lead → specialist order;
  - depth 3 is refused;
  - an out-of-line assignment is refused.

### CP13 — Mission board and SOP-080 receipt
- **Build:**
  - add phases, width, critical path and per-phase spend to the board model and the *Live jobs* card (phone-first);
  - map the run to the SOP-080 stages (master section 7);
  - fill the clearance receipt from the Synaxis receipt.
- **Tests:** the board model built from a recorded trace, and the receipt fields filled.

### CP14 — Learning loop
- **Build:**
  - track records are stored in Firestore (`tenants/{t}/synaxis_track_records`);
  - learning records feed Aeonic as lesson proposals, which only Joe can approve;
  - an unmatched skill raises a Genesis suggestion.
- **Tests:**
  - records persist across restarts;
  - a proposal is never applied without approval.

### CP15 — Live trial
- **Build:** a Founder switch per mission type (*Run on Synaxis*), off by default; shadow-against-live comparison reports.
- **Done when:** Joe has compared shadow and live results on real work and chosen what to switch on.

## Phase C — product

### CP16 — Product extraction
- **Build:**
  - move `packages/synaxis` to its own repository, with history kept;
  - publish as source-available (Joe, 23 Nov 2026):
    - add `LICENSE` with the official PolyForm Noncommercial 1.0.0 text, copied unchanged from polyformproject.org;
    - add a `Required Notice: Copyright Noct-Tech` line;
    - add a commercial-licence contact (contact@noct-tech.com.au);
    - get the licence reviewed before publishing (not legal advice);
  - a product page on the Noct-Tech website (outcomes only);
- **Done when:** the Hive installs Synaxis as a dependency, like any other customer.

### CP17 — Commercial Hive (Vespiary) integration
- **Depends on:** CP16, and the Vespiary build itself (it has no code yet).
- **Build:**
  - a Vespiary adapter, like the Hive's: Exarch starts runs, Epoptic plans and checks, and the leads plus their Ergates form the worker pool;
  - one Synaxis tenant per customer workspace: track records, board, traces and receipts are stored per customer;
  - plan credits become run budgets; over-cap runs ask the customer to approve extra credits or buy a pack;
  - per-plan limits (parallel nodes, run size);
  - the customer's approval and Pause/Stop controls;
  - the screen port is on in every workspace.
- **Tests:**
  - two customers' runs never see each other's records, posts or lessons;
  - an over-cap run is refused without the customer's approval;
  - plan limits are enforced;
  - no Noct-Tech data reaches a customer workspace.
- **Done when:** a test customer workspace runs a full job on Synaxis, end to end, within its plan's credits.

### Later options (not scheduled)
- A reproducible public benchmark run (needs Joe's compute approval).
- Fine-tuning a small orchestrator on N.I.C from the saved process data.
- Market-based self-orchestration (coordinator-free swarms).

---


### CP18 — Verified-only evidence board (registered 25 Nov 2026)
- **Why:** Google DeepMind's quantum-algorithm agent teams only let a result into their shared notebook after Lean had checked it. It is the safeguard the proof-engine product needs.
- **Build:** an optional Admission port. When a host supplies one, a deterministic checker (a compiler, a test suite, Lean or Dafny) must accept a worker's evidence before it is posted. A refusal quarantines the post with the checker's reason. Without the port, the board behaves as today.
- **Tests:** a refused post never reaches dependents or the verifier; a checker error counts as a refusal; runs without the port are unchanged.

### CP19 — Exchange rounds between independent teams (registered 25 Nov 2026)
- **Why:** in the same DeepMind work, independent teams met every four hours to trade ideas, and the best cost fell round by round. The paper reports no ablation, so this must be measured, not assumed.
- **Build:** an opt-in topology that repeats blind team phases and an exchange phase, keeps the best checked result with its score, and stops on a round limit, a budget limit or no improvement.
- **Tests:** rounds respect every limit and the budget; the best result never gets worse; the metrics compare the rounds against a plain fan-out of the same size.
## Checkpoint summary

| CP | Delivers | Touches the live Hive? |
|---|---|---|
| 00 | Approved blueprint | No |
| 01–10 | Standalone engine | No |
| 11 | Shadow plans on real missions | Read-only |
| 12–14 | Command chain, board, learning | Behind a switch that is off |
| 15 | Live trial | Only mission types Joe switches on |
| 16 | Product release | Hive becomes a customer |
| 17 | Commercial Hive (Vespiary) on Synaxis | No: separate product, isolated per customer |
| 18 | Verified-only board (admission check) | No: off unless a host supplies a checker |
| 19 | Exchange rounds between independent teams | No: opt-in topology, measured against plain fan-out |
