# Noct Synaxis — Master Blueprint v0.1
Status: DRAFT. Waiting for Founder approval. Nothing is built until Joe approves this blueprint and the build guide.
Owner: Joe King, Founder, Noct-Tech. His word is the final authority on every decision here. Date: 23 November 2026
Companion: SYNAXIS_STEP_BY_STEP_BUILD_BLUEPRINT_v0.1.md



## 1. What Synaxis is
Synaxis is Noct-Tech’s own multi-agent orchestration engine. It takes a goal and decides whether one agent or a team
should do it. It writes the plan as a program, picks the right worker for each part, runs the parts in the right order or at
the same time, checks the answer, keeps spending inside a budget, and files a receipt that proves what happened.

     First customer: the Hive. The Owl, Queen Bee and the leads run their missions on it.
     Second customer: the public Hive (Vespiary). The public edition runs on the same engine.
     Product: a standalone engine other companies can build on. It does not depend on the Hive, Google or any
     model maker.

The working name is Synaxis, from the Greek for “an assembly gathered for a purpose”. Joe may rename it. No
trademark search has been done (Joe’s decision of 4 Nov 2026: he files trademarks himself).

## 2. Design principles

Each principle comes from a measured result in the November 2026 research brief (section 15).

 1. Single agent by default. Use a team only when the task splits into independent parts. In Google/MIT’s study of
    180 setups, teams gained +80.8% on tasks that split, lost 39–70% on step-by-step tasks, and stopped paying
    once one agent scored above about 45%.
 2. The plan is a program. The lead writes the whole workflow as a checked program (phases, tasks,
    dependencies), and the engine runs it. The lead does not steer one call at a time. Sources: DynaFlow (+10.9
    points over the best baseline) and Claude dynamic workflows.
 3. Plan first, pick workers second. The plan names the skills each task needs, never a worker. A matcher picks
    workers at run time from their track record. New workers join without changing the planner. Source: DeOrch.
 4. Isolated contexts, conclusions only. Each worker gets only what its task needs and returns a conclusion with
    evidence, never its whole transcript. Sources: Kimi Agent Swarm, AOrchestra (+16.28%).
 5. Gather blind, integrate under a gate. Searchers post findings without reading each other, so one early
    mistake cannot spread. A failed final check reopens the search instead of only rejecting the answer. Source:
    ArcticSwarm (82.6% vs 70.6%).
 6. A shared board, not a debate. Workers share one evidence board. Persistent shared memory beat debate
    (+0.135) in the largest design-space study to date.
 7. Workers can ask for changes. A worker can ask the lead to change its brief while it keeps working. Source:
    POrchestra (+9.1%).
 8. Real parallelism only. The engine detects “serial collapse” (everything handed to one worker) and “fake
    parallelism” (work split into pointless pieces). Source: Kimi PARL.
 9. Budgets and authority from the start. Every phase has a spend cap. Money is reserved before a task starts.
    Going over means asking Joe. Source: Replit Missions. Runaway spending is the failure vendors talk about most.
## 10. Provider-neutral. The engine never calls a model itself. The host plugs in planners, workers and checkers. The
    Hive stays Gemini-first, with Claude as the optional second provider (Founder decision, 17 Nov 2026).
## 11. It learns without retraining. Every result updates the workers’ track records. Every revision request and failed
    check is saved as training-quality data. Lessons become skills only when Joe approves them.
## 12. Fail closed, evidence first. An invalid plan, a missing worker or a failed check stops the run safely. Nothing is
    called complete until its evidence is saved.

## 3. Research → Synaxis feature map

                   Defining feature (source)                                           Synaxis component

Task-structure routing and the saturation threshold (Scaling Agent   Router
Systems, Google/MIT)

Agent-written executable workflow (DynaFlow; Claude dynamic          Program + Validator + Runtime
workflows)

workflows)

Worker-agnostic planning with probe-based matching (DeOrch)          Matcher

Sub-agent = (instruction, context, tools, model), spawned on         TaskNode + Assignment
demand (AOrchestra)

Isolated contexts and conclusion-only returns (Kimi Agent Swarm)     Assignment + WorkerReport

Trained orchestrator with parallelism rewards; serial collapse and   Parallelism monitor + learning ledger
fake parallelism (Kimi PARL)

Blind gathering gate plus an integration gate that reopens search    Board + Integration gate
(ArcticSwarm)

Shared memory beats debate; placeholder context routing (Mining      Board + contextFrom routing
the Design Space)

Mid-run revision requests used as process rewards (POrchestra /      Revision channel + learning ledger
OPOD)

Market-based, coordinator-free self-orchestration (MPT)              Future option, section 12

Cross-model checking before the lead answers (Perplexity             Verifier port with model-diversity rule
Multiagent, Model Council)

Outcome budgets, approval rules, per-phase spend (Replit             Budget ledger + Approval port
Missions)

Persistent manager over many sessions (Devin Bots)                   Long-running runs via the Hive’s Cloud Run Job dispatcher

Shared team context and agent-to-agent coordination (Cursor          Board shared across runs of one mission
Projects)

Cross-agent tracing with OpenTelemetry GenAI conventions             Trace
(Azure Monitor)

Agents with their own identity and accountable owner                 Worker identity = Hive agent identity
(Foundry/Entra)

Single-agent baseline matches homogeneous teams at lower cost        Router default + shadow comparison
(OneFlow)


## 4. Gap analysis A — the Hive today vs the research
What the Hive already has is kept and reused. Synaxis fills the gaps around it.

           Capability                      Hive today (file)                           Gap                           Bridge

Planning                        CanonicalAutonomousMissionRunner.ts:     No whole-plan program. No        Synaxis Program + Runtime.
                                Queen Bee decides one tool call per      parallel work. Long jobs burn    The existing runner stays as
                                step, up to 64 steps a run               steps one at a time              the per-worker executor

Choosing the worker             The planner names agentId directly       Planning and worker choice       Matcher with per-skill track
                                                                         are tied together. No track      records
                                                                         record is used

Context                         One shared Symphony context per          Workers see everything.          Isolated Assignment. Only the
                                mission (SymphonyCoordinator)            Context grows without limit      conclusions named in
                                                                                                          contextFrom are passed in

Shape of the work               Always the same loop                     No check on whether a team       Router, single agent by
                                                                         helps or hurts                   default

Checking the answer             SOP-080 clearance gate (clearance/)      Stage checks only. No            Integration gate + Verifier,
                                checks stages and files a receipt        evidence-integration gate, no    mapped into the VERIFY
                                                                         reopening of search, no          stage
                                                                         cross-model check

Worker feedback                 Workers cannot talk back mid-run         Bad briefs fail silently         Revision channel

Parallelism health              None                                     Collapse and fake splitting      Parallelism monitor
                                                                         are not detected

Budget                          One mission budget                       No per-phase caps. Money is      Budget ledger with
                                (CanonicalMissionAuthorityService),      not reserved before a task       reservations and ask-to-raise
                                a step budget, and a spend ledger

Founder control                 Pause, Stop, Cancel, Emergency Halt,     —                                Reused. Read before every
                                Add to Job (CanonicalMissionControl)                                      task start

Chain of command                Owl → Queen Bee → leads →                Enforced, but leads cannot       Nested runs (depth 2): a
                                specialists, enforced per call           run their own sub-teams in       lead’s task can be its own
                                                                         parallel                         Synaxis run for its swarm

Security                        Sentinel screens tool output             Agent-to-agent messages are      Every board post and

                             (CanonicalSentinelScreen)                 not screened                     conclusion goes through the
                                                                                                        Sentinel screen port

Live view                    Mission board (MissionBoard.ts)           No phases, width, critical       New board fields fed by the
                                                                       path or per-phase spend          Synaxis trace

Learning                     Aeonic lessons, lesson shadow trials,     Results do not change who        Learning ledger → matcher
                             agent learning service                    gets picked                      records + lesson proposals
                                                                                                        for Joe

Agent creation               Genesis, temporary agent factory          —                                Reused. The matcher reports
                                                                                                        “no worker has this skill” to
                                                                                                        Genesis


## 5. Gap analysis B — gaps in the field that Synaxis closes
These are the open problems in the November 2026 products and papers. They are where Synaxis can beat the
market.

  1. Unverifiable claims. Most vendors publish no reproducible benchmarks; Perplexity, Replit and Cognition figures
     are self-reported. → Every Synaxis run files a receipt (plan, workers, evidence, checks, spend). The engine ships
     with its own reproducible comparison harness.
  2. Teams used where they hurt. Products push swarms, but research shows step-by-step work gets worse. → The
     router decides, and logs its reasons, before any team is formed.
  3. Learning needs your own trained model. Learned orchestrators (Kimi, DynaFlow, Orchestra-o1) need RL
     training most companies cannot do. → Synaxis learns from track records with no training. It also saves revision
     and failure data in a format ready for a later training run (section 12).
  4. Cost runaway. → Money is reserved before each task, every phase has a cap, and going over needs approval.
  5. Prompt injection between agents. In a swarm, one poisoned web page can take over the team through a
     teammate’s conclusion. → Every agent-to-agent message is screened, not just tool output.
  6. Lock-in. Each lab’s swarm runs only that lab’s models. → Ports for any model. The checker should use a different
     model from the worker when one is available.
  7. Weak human authority. → Approval is a port. In the Hive it is Joe’s registered device, matching his 6 Nov 2026
     authority model.
  8. No phone-first oversight. → The trace feeds the Hive mission board, which is built phone-first.

## 6. Architecture

                 ┌────────────────────────── HOST (the Hive, Vespiary, any app) ──────────────────────────┐
                 │ PlannerPort    WorkerPort   VerifierPort   ApprovalPort   ControlPort   ScreenPort       │
                 │ TrackRecordStore    TraceSink                                                          │
                 └───────▲───────────▲────────────▲──────────────▲─────────────▲────────────▲─────────────┘
                         │           │            │              │             │            │
 goal + signals ─► ROUTER ─► PLANNER ─► VALIDATOR ─► RUNTIME (phase scheduler) ─────────────────► RESULT + RECEIPT
                                                    │   ├─ MATCHER (worker choice + track records)
                                                    │   ├─ BUDGET LEDGER (reserve / commit / ask)
                                                    │   ├─ BOARD (blind gather, shared evidence)
                                                    │   ├─ REVISION CHANNEL
                                                    │   ├─ INTEGRATION GATE (verify → pass / reopen)
                                                    │   ├─ PARALLELISM MONITOR
                                                    │   └─ TRACE + LEARNING LEDGER


### 6.1 Components

                 Component                               Responsibility                               Fails closed when

Router                                    Turns task signals (number of sub-               Signals are missing → SINGLE
                                          problems, independence, chain length, tool
                                          share, single-agent estimate, distinct skills)
                                          into SINGLE, PIPELINE, FANOUT or SWARM,
                                          with a width and written reasons

Planner port                              The host’s lead model writes a                   Output does not parse → run rejected
                                          WorkflowProgram as JSON in a fixed format.
                                          It is also asked to revise a node or reopen
                                          gathering

Validator                                 Checks the program: unique ids, no cycles,       Any error → run rejected, with reasons
                                          dependencies only on the same or earlier
                                          phases, known tools, limits (nodes, agents,
                                          depth), duplicate tasks, budgets, approval
                                          flags

Matcher                                  Picks a worker for each node from the skills    No worker has the skills → node fails with
                                         it needs, using the track record (UCB           UNMATCHED, and the Hive can ask Genesis
                                         score), tier and cost. It learns from every
                                         result

Runtime                                  Runs phases in order and the nodes inside       Control read fails → pause
                                         a phase at the same time, up to the
                                         concurrency limit, following dependencies.
                                         It builds each isolated Assignment, handles
                                         revisions, and reads Control before every
                                         node

Budget ledger                            Reserves a node’s estimate before it starts     Approval missing → stop at the phase
                                         and records the real cost after. Enforces       boundary, keeping all work
                                         phase and run caps. Asks to raise a cap

Board                                    Shared evidence store for the run. In a         Screen flags a post → it is quarantined, not
                                         blind phase, nodes cannot read posts from       shared
                                         the same phase. Every post goes through
                                         the Screen port first

Revision channel                         A worker returns REVISE with a reason. The      Limit reached → node fails
                                         planner may change that node’s brief, at
                                         most N times per node. Each request is
                                         logged as a process signal

Integration gate                         After the last phase, the Verifier checks the   Out of reopens → FAILED, with the
                                         candidate answer against the board. Pass        problems listed
                                         → done. Fail with reopen → the planner
                                         adds a gather phase, up to N reopens

Parallelism monitor                      Measures width per phase, critical-path         Reports only. It does not stop runs
                                         steps, serial collapse and fake parallelism

Trace                                    One event per decision (route, plan,            —
                                         validate, assign, start, report, revise,
                                         reserve, commit, screen, verify, reopen,
                                         finish). Uses OpenTelemetry GenAI-
                                         compatible fields

Learning ledger                          Collects one record per node (worker, skills,   —
                                         success, cost, revisions) plus run-level
                                         process signals, ready for the track-record
                                         store and Aeonic proposals


### 6.2 Key data types (summary)

     TaskNode: id, instruction, required skills, dependencies, contextFrom (whose conclusions it receives), tools, model
     tier (fast / standard / deep), estimated cost, approval flag. It never names a worker.
     Phase: id, title, kind (GATHER, BUILD, VERIFY, INTEGRATE, GENERAL), nodes, blind flag, budget cap.
     WorkflowProgram: id, goal, topology, phases.
     Assignment: what a worker receives (the node, the chosen worker, the routed context, readable board posts,
     attempt number).
     WorkerReport: DONE, FAILED or REVISE, plus the conclusion (size-limited), evidence items (source + claim), real
     cost and an optional revision request.
     RunResult: status (COMPLETED, FAILED, PAUSED, STOPPED, REJECTED), answer, per-phase outcomes, board
     snapshot, spend, metrics, parallelism findings, learning records and trace.

## 7. A run from start to finish

                   #                                         Step                                      SOP-080 stage

1                                        The host sends the goal and task signals        UNDERSTAND

2                                        The router picks the topology and width,        UNDERSTAND
                                         with reasons

3                                        The planner writes the program. SINGLE          PLAN
                                         gives a one-node program


4                                        The validator checks the program. Any           PLAN
                                         error → REJECTED

5                                        For each phase in order:                        BUILD

5a                                       – Control is read. STOP → the run stops with

                                            work kept

5b                                          – Each ready node: match a worker,
                                            reserve budget, get approval if flagged,
                                            build an isolated Assignment, run it

5c                                          – Each report: screen it, post it to the
                                            board, commit the cost, record the
                                            learning, handle REVISE

6                                           The integration gate checks the answer. A          VERIFY
                                            fail with reopen → the planner adds a
                                            gather phase → back to 5

7                                           The result, metrics, parallelism findings and      DELIVER
                                            receipt are filed. Evidence is saved before
                                            COMPLETED is set


In the Hive, steps 1–4 answer the UNDERSTAND and PLAN gates, and step 7 fills the SOP-080 receipt. The existing
clearance gate keeps its authority.

## 8. Limits and defaults
The defaults are conservative because spending competes with essentials (Founder context). Every value is
configurable.

                              Setting                                            Hive default                          Product ceiling

Max nodes started per run                                         24                                           1,000

Max parallel nodes                                                4                                            64

Max nodes per phase                                               12                                           300

Nesting depth (a lead’s own sub-team)                             2                                            3

Revisions per node                                                2                                            5

Integration reopens                                               2                                            5

Conclusion size returned                                          4,000 characters                             16,000

Run budget                                                        From mission authority                       Host-set

Router saturation threshold                                       0.45                                         Host-set


## 9. Security and authority
      Inter-agent screening: every conclusion and board post passes the Screen port. In the Hive that is Sentinel,
      matching the 7 Nov 2026 direction that external content is screened before it reaches the Hive, Aeonic or Joe.
      Approval: nodes flagged approvalRequired and budget raises go to the Approval port. In the Hive that is Joe’s
      registered device (6 Nov 2026 authority model).
      Deploy-class actions: deploy and Cloud Run actions stay limited to Joe, Queen Bee and the Owl (4 Nov 2026).
      Synaxis never widens a worker’s tools beyond its Hive bindings.
      No self-modification: workers cannot change their own skills, tools or the program. Revisions go through the
      planner and are logged.
      Lessons: track records update automatically, which is a measurement. New skills or behaviour come only from
      Aeonic lessons Joe approves (1 Nov 2026).

## 10. Hive integration

                              Hive role                                                            Synaxis role

Joe                                                                    Approval and Control ports (device-bound)

The Owl                                                                Receives the goal and starts the run

Queen Bee                                                              Planner port: writes and revises the program, and reopens
                                                                       gathering

Leads (Forge, Sentinel, Horizon, Vanta, Axiom, Vanguard, Argus,        Workers in the matcher pool. A lead’s node can become a nested
Recon Prime)                                                           run for its own specialists (depth 2)

Specialists / swarm drones                                             Workers inside a lead’s nested run

Existing mission runner                                                Worker executor: runs one node with the governed tool gateway,
                                                                       chain of command, Sentinel screen and evidence rules unchanged

SOP-080 clearance gate                                                 Keeps its stages. Synaxis fills the receipt

Mission board                                                 Shows phases, width, critical path and per-phase spend from the
                                                              trace

Aeonic                                                        Gets learning records and lesson proposals

Genesis                                                       Gets “no worker has these skills” signals


The Hive adapter lives in src/lib/synaxis/ and is registered in the module manifest. The engine lives in packages/synaxis/
and contains no Hive or provider code, so it can move to its own repository unchanged.

## 11. Measurement — nothing is claimed until it is measured
  1. Shadow trial: Synaxis plans the Hive’s real past missions next to the current runner, read-only. Compared:
     success, steps, wall time, critical path and cost.
  2. Live trial: Joe picks the mission types that switch over.
  3. Product benchmark (optional, later): a public, reproducible harness on an open benchmark, published with
     its config. It runs only after Joe approves the compute cost.

## 12. Learning roadmap

     Now: track records (UCB) per worker and skill, plus revision and failure records.
     Later (option, not committed): use the saved process data to fine-tune a small orchestrator on Noct-Tech’s
     own hardware (N.I.C). This follows the “train only the orchestrator, freeze the workers” pattern from Kimi,
     DynaFlow and POrchestra.
     Later (option): market-based bidding (MPT) for coordinator-free swarms.

## 13. Product packaging
     Engine: @noct-tech/synaxis (TypeScript, Node 22+). It has zero runtime dependencies.
     Editions: Hive internal, Vespiary public edition, and a developer SDK. Hosting and pricing are Joe’s call.
     Licence: open or closed is Joe’s call (section 14).
     Public copy: sells outcomes without revealing internals (Noct-Tech public/internal rule).

## 14. Open decisions for Joe

  1. Keep the name Synaxis or pick another.
  2. Licence: closed commercial, source-available, or open core.
  3. The Hive defaults in section 8 (especially max parallel nodes and run size).
  4. Whether the Verifier may use Claude for model diversity when the key has credits, or stays Gemini-only for now.
  5. Whether leads may run nested sub-teams in the first release, or only in a later checkpoint.

## 15. Sources
All are from the research brief of 23 Nov 2026 (Multi-Agent_Orchestration_Breakthroughs_Nov2026.pdf): DynaFlow (arXiv
2610.34467); Mining the Design Space of Multi-Agent Workflows (2610.31709); Learning Self-Orchestration in
Decentralized Agent Swarms (2610.22322); Proactive Agentic Orchestration (2610.13485); Decoupled Multi-Agent
Orchestration (2610.07556); ArcticSwarm (2609.01870); Orchestra-o1 (2606.13707); Collator (2605.14483);
AOrchestra (2602.03786); Towards a Science of Scaling Agent Systems (2512.08296); Rethinking the Value of Multi-
Agent Workflow (2601.12307); Kimi Agent Swarm / PARL; Claude Managed Agents dynamic workflows; Perplexity
Multiagent; Replit Missions; Devin Bots; Cursor Projects; Microsoft Agent Framework and Foundry (Ignite 2026); OpenAI
Agents SDK and Dots; the A2A protocol.
