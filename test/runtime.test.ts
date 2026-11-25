/**
 * Runtime tests. Every port here is a test double with fixed, labelled behaviour;
 * nothing pretends to be a real model or a real Hive agent.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  HIVE_DEFAULT_LIMITS,
  Matcher,
  runProgram,
  type ApprovalDecision,
  type Assignment,
  type ControlSignal,
  type Phase,
  type PlannerPort,
  type RunInput,
  type ScreenVerdict,
  type SynaxisLimits,
  type TaskNode,
  type TraceEvent,
  type TrackRecord,
  type VerifierPort,
  type WorkerProfile,
  type WorkerReport,
  type WorkflowProgram,
} from '../src/index';

const COST = 10;
const RUN_BUDGET = 1_000;
const TINY_BUDGET = 15;
/** Promise turns a worker waits, so parallel tasks overlap without using timers. */
const WORK_YIELDS = 5;
const PARALLEL_LIMIT = 2;
const FIVE = 5;
const ONE = 1;
const TWO = 2;
const ZERO = 0;
const THREE = 3;
const FOUR = 4;
const NEGATIVE = -1;
const REVISION = { reason: 'Need the 2025 figures', proposedChange: 'Add the annual report' };
const INTEGRATION_PROBLEM = 'The annual figures still need a direct source.';

type WorkerBehaviour = (assignment: Assignment) => Promise<WorkerReport> | WorkerReport;

function requestRevision(): WorkerReport {
  return { status: 'REVISE', conclusion: 'Draft conclusion', evidence: [], cost: ONE, revision: REVISION };
}

/** Yield to other promises a few times, so tasks started together are running at once. */
async function pause(turns: number): Promise<void> {
  await Array.from({ length: turns }).reduce<Promise<void>>(async previous => { await previous; }, Promise.resolve());
}

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  return { id, instruction: `Do ${id}`, requiredSkills: ['research'], dependsOn: [], contextFrom: [], tools: [], modelTier: 'standard', estimatedCost: COST, ...overrides };
}

function phase(id: string, nodes: TaskNode[], overrides: Partial<Phase> = {}): Phase {
  return { id, title: id, kind: 'GENERAL', nodes, ...overrides };
}

function program(phases: Phase[], overrides: Partial<WorkflowProgram> = {}): WorkflowProgram {
  return { id: 'run-1', goal: 'Test goal', topology: 'FANOUT', phases, ...overrides };
}

interface Harness {
  readonly input: RunInput;
  readonly assignments: Assignment[];
  readonly events: TraceEvent[];
  readonly saved: TrackRecord[][];
  readonly order: string[];
  readonly concurrency: { max: number };
}

interface HarnessOptions {
  readonly behaviours?: Record<string, WorkerBehaviour>;
  readonly control?: () => Promise<ControlSignal>;
  readonly approval?: ApprovalDecision;
  readonly approve?: RunInput['ports']['approval']['request'];
  readonly screen?: (text: string) => ScreenVerdict;
  readonly workers?: WorkerProfile[];
  readonly runBudget?: number;
  readonly parallel?: number;
  readonly saveFails?: boolean;
  readonly reviseNode?: PlannerPort['reviseNode'];
  readonly reopen?: PlannerPort['reopen'];
  readonly integrate?: VerifierPort['integrate'];
  readonly limits?: Partial<SynaxisLimits>;
}

function harness(prog: WorkflowProgram, options: HarnessOptions = {}): Harness {
  const assignments: Assignment[] = [];
  const events: TraceEvent[] = [];
  const saved: TrackRecord[][] = [];
  const order: string[] = [];
  const concurrency = { max: 0 };
  let running = 0;
  let clock = 0;
  const workers = options.workers ?? [{ id: 'w1', skills: ['research', 'writing'], maxTier: 'deep', costWeight: ONE, enabled: true }];
  const input: RunInput = {
    program: prog,
    matcher: new Matcher(workers),
    limits: { ...HIVE_DEFAULT_LIMITS, maxParallelNodes: options.parallel ?? HIVE_DEFAULT_LIMITS.maxParallelNodes, ...options.limits },
    knownTools: new Set(['web_search']),
    runBudget: options.runBudget ?? RUN_BUDGET,
    ports: {
      now: () => { clock += ONE; return clock; },
      control: { read: options.control ?? (async () => 'CONTINUE') },
      approval: { request: options.approve ?? (async () => options.approval ?? 'APPROVED') },
      planner: {
        ...(options.reviseNode ? { reviseNode: options.reviseNode } : {}),
        ...(options.reopen ? { reopen: options.reopen } : {}),
      },
      ...(options.integrate ? { verifier: { integrate: options.integrate } } : {}),
      screen: { screen: async ({ text }) => options.screen?.(text) ?? { safe: true } },
      trace: { emit: event => events.push(event) },
      trackRecords: {
        load: async () => [],
        save: async records => {
          if (options.saveFails) throw new Error('store offline');
          saved.push([...records]);
        },
      },
      worker: {
        execute: async assignment => {
          assignments.push(assignment);
          order.push(`start:${assignment.node.id}`);
          running += ONE;
          concurrency.max = Math.max(concurrency.max, running);
          try {
            await pause(WORK_YIELDS);
            const behaviour = options.behaviours?.[assignment.node.id];
            return behaviour
              ? await behaviour(assignment)
              : { status: 'DONE', conclusion: `Conclusion of ${assignment.node.id}`, evidence: [{ source: 'test', claim: assignment.node.id }], cost: assignment.node.estimatedCost };
          } finally {
            running -= ONE;
            order.push(`end:${assignment.node.id}`);
          }
        },
      },
    },
  };
  return { input, assignments, events, saved, order, concurrency };
}

function statuses(result: Awaited<ReturnType<typeof runProgram>>): Record<string, string> {
  return Object.fromEntries(result.nodes.map(outcome => [outcome.nodeId, outcome.status]));
}

describe('Synaxis runtime', () => {
  it('runs a three-phase program end to end, in order, with a full trace', async () => {
    const prog = program([
      phase('gather', [node('a'), node('b')], { kind: 'GATHER', blind: true }),
      phase('build', [node('c', { contextFrom: ['a', 'b'] })]),
      phase('write', [node('d', { contextFrom: ['c'], requiredSkills: ['writing'] })], { kind: 'INTEGRATE' }),
    ]);
    const h = harness(prog);
    const result = await runProgram(h.input);
    expect(result.status).toBe('COMPLETED');
    expect(statuses(result)).toEqual({ a: 'DONE', b: 'DONE', c: 'DONE', d: 'DONE' });
    expect(result.budget).toMatchObject({ spent: COST * FOUR, reserved: ZERO });
    expect(result.board.posts.map(post => post.nodeId)).toEqual(['a', 'b', 'c', 'd']);
    expect(h.order.indexOf('start:c')).toBeGreaterThan(Math.max(h.order.indexOf('end:a'), h.order.indexOf('end:b')));
    expect(result.trace).toEqual(h.events);
    expect(result.metrics.totalSteps).toBe(FOUR);
    expect(result.attempts.map(attempt => attempt.nodeId)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.attempts[0]).toMatchObject({ instruction: 'Do a', workerId: 'w1', cost: COST, status: 'DONE' });
    expect(result.trace.find(event => event.type === 'node.started')?.attributes).toMatchObject({
      'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.id': 'w1',
    });
    const types = h.events.map(event => event.type);
    expect(types[0]).toBe('run.validated');
    expect(types.at(-1)).toBe('run.finished');
    expect(types.filter(type => type === 'phase.started')).toHaveLength(THREE);
    expect(types.filter(type => type === 'node.started')).toHaveLength(FOUR);
  });

  it('keeps the budget and worker trace in the receipt when the exporter fails', async () => {
    const { input } = harness(program([phase('p', [node('a')])]));
    const trace = { emit: () => { throw new Error('export offline'); } };
    const result = await runProgram({ ...input, ports: { ...input.ports, trace } });
    expect(result.status).toBe('COMPLETED');
    expect(result.trace.map(event => event.type)).toEqual(expect.arrayContaining(['node.started', 'budget.committed', 'run.finished']));
  });

  it('keeps dependency order inside a phase', async () => {
    const h = harness(program([phase('p', [node('a'), node('b', { dependsOn: ['a'], contextFrom: ['a'] })])]));
    await runProgram(h.input);
    expect(h.order.indexOf('start:b')).toBeGreaterThan(h.order.indexOf('end:a'));
  });

  it('runs independent tasks at the same time, never above the parallel limit', async () => {
    const tasks = Array.from({ length: FIVE }, (_, index) => node(`t${index}`));
    const limited = harness(program([phase('p', tasks)]), { parallel: PARALLEL_LIMIT });
    expect((await runProgram(limited.input)).status).toBe('COMPLETED');
    expect(limited.concurrency.max).toBe(PARALLEL_LIMIT);
    const wide = harness(program([phase('p', tasks)]));
    await runProgram(wide.input);
    expect(wide.concurrency.max).toBeGreaterThan(ONE);
  });

  it('gives each worker only its routed context and the board it may read', async () => {
    const h = harness(program([
      phase('gather', [node('a'), node('b')], { kind: 'GATHER', blind: true }),
      phase('write', [node('w', { contextFrom: ['a'], requiredSkills: ['writing'] })]),
    ]));
    await runProgram(h.input);
    const byNode = Object.fromEntries(h.assignments.map(assignment => [assignment.node.id, assignment]));
    expect(byNode.a?.context).toEqual({});
    expect(byNode.b?.board.map(post => post.nodeId)).toEqual([]);
    expect(byNode.w?.context).toEqual({ a: 'Conclusion of a' });
    expect(byNode.w?.board.map(post => post.nodeId)).toEqual(['a', 'b']);
    expect(byNode.w).toMatchObject({ runId: 'run-1', phaseId: 'write', workerId: 'w1', attempt: ONE });
  });

  it('stops at a task boundary and keeps the finished work', async () => {
    let reads = 0;
    const h = harness(program([phase('p', [node('a')]), phase('q', [node('b')]), phase('r', [node('c')])]), {
      control: async () => { reads += ONE; return reads > ONE ? 'STOP' : 'CONTINUE'; },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('STOPPED');
    expect(statuses(result)).toEqual({ a: 'DONE', b: 'NOT_STARTED', c: 'NOT_STARTED' });
    expect(result.board.posts.map(post => post.nodeId)).toEqual(['a']);
    expect(result.nodes[1]).toMatchObject({ code: 'RUN_STOPPED' });
  });

  it('stops safely when the control state cannot be read', async () => {
    const h = harness(program([phase('p', [node('a')])]), { control: async () => { throw new Error('offline'); } });
    const result = await runProgram(h.input);
    expect(result.status).toBe('STOPPED');
    expect(h.assignments).toHaveLength(ZERO);
    expect(result.reasons[0]).toContain('could not be read');
  });

  it('turns a crashing worker into a failed task, skips what depended on it, and carries on', async () => {
    const h = harness(program([phase('p', [node('a'), node('b', { dependsOn: ['a'] }), node('c')])]), {
      behaviours: { a: () => { throw new Error('model timeout'); } },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('FAILED');
    expect(statuses(result)).toEqual({ a: 'FAILED', b: 'SKIPPED', c: 'DONE' });
    expect(result.nodes[0]).toMatchObject({ code: 'WORKER_ERROR', reason: 'model timeout', cost: COST });
  });

  it('skips later-phase tasks that depended on a failed one', async () => {
    const h = harness(program([phase('p', [node('a')]), phase('q', [node('b', { dependsOn: ['a'] }), node('c')])]), {
      behaviours: { a: () => ({ status: 'FAILED', conclusion: '', evidence: [], cost: ONE, error: 'no data' }) },
    });
    const result = await runProgram(h.input);
    expect(statuses(result)).toEqual({ a: 'FAILED', b: 'SKIPPED', c: 'DONE' });
    expect(result.nodes[0]).toMatchObject({ code: 'WORKER_FAILED', reason: 'no data' });
  });

  it('rejects an invalid program before any worker is called', async () => {
    const h = harness(program([phase('p', [node('a', { tools: ['launch_missiles'] })])]));
    const result = await runProgram(h.input);
    expect(result.status).toBe('REJECTED');
    expect(h.assignments).toHaveLength(ZERO);
    expect(result.validation.errors[0]?.code).toBe('UNKNOWN_TOOL');
    expect(h.events.map(event => event.type)).toEqual(['run.rejected', 'run.finished']);
  });

  it('fails a task no worker can do, naming the missing skill', async () => {
    const result = await runProgram(harness(program([phase('p', [node('a', { requiredSkills: ['law'] })])])).input);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'UNMATCHED', missingSkills: ['law'], reason: expect.stringContaining('law') });
  });

  it('asks approval for flagged tasks and never runs a denied one', async () => {
    const denied = harness(program([phase('p', [node('a', { approvalRequired: true }), node('b')])]), { approval: 'DENIED' });
    const result = await runProgram(denied.input);
    expect(statuses(result)).toEqual({ a: 'DENIED', b: 'DONE' });
    expect(denied.assignments.map(assignment => assignment.node.id)).toEqual(['b']);
    const approved = harness(program([phase('p', [node('a', { approvalRequired: true })])]));
    expect((await runProgram(approved.input)).status).toBe('COMPLETED');
  });

  it('pauses when the budget runs out and approval is refused, keeping the work done', async () => {
    const h = harness(program([phase('p', [node('a')]), phase('q', [node('b')]), phase('r', [node('c')])]), { runBudget: TINY_BUDGET, approval: 'DENIED' });
    const result = await runProgram(h.input);
    expect(result.status).toBe('PAUSED');
    expect(statuses(result)).toEqual({ a: 'DONE', b: 'NOT_STARTED', c: 'NOT_STARTED' });
    expect(result.nodes[1]).toMatchObject({ code: 'BUDGET_DENIED' });
    expect(result.nodes[2]).toMatchObject({ code: 'RUN_PAUSED' });
  });

  it('fails a task whose conclusion the screen quarantines, so nothing downstream sees it', async () => {
    const h = harness(program([phase('p', [node('a')]), phase('q', [node('b', { contextFrom: ['a'] })])]), {
      screen: text => (text.includes('Conclusion of a') ? { safe: false, reason: 'Prompt injection' } : { safe: true }),
    });
    const result = await runProgram(h.input);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'QUARANTINED', reason: 'Prompt injection' });
    expect(h.assignments.find(assignment => assignment.node.id === 'b')?.context).toEqual({});
    expect(result.board.quarantined).toHaveLength(ONE);
  });

  it('charges the estimate and fails the task when the report cannot be read', async () => {
    const h = harness(program([phase('p', [node('a')])]), {
      behaviours: { a: () => ({ status: 'DONE', conclusion: 'x', evidence: [], cost: NEGATIVE }) },
    });
    const result = await runProgram(h.input);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'BAD_REPORT', cost: COST });
    expect(result.budget.spent).toBe(COST);
  });

  it('records a revision request when the host has no revision planner', async () => {
    const h = harness(program([phase('p', [node('a')])]), {
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'REVISION_REQUESTED', reason: REVISION.reason });
    expect(result.revisions[0]).toMatchObject({ outcome: 'REVISION_REQUESTED', request: REVISION });
  });

  it('validates and reruns the revised brief before releasing its dependents', async () => {
    const reviseNode = vi.fn<PlannerPort['reviseNode']>(async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }));
    const h = harness(program([phase('p', [node('a'), node('b', { dependsOn: ['a'], contextFrom: ['a'] })])]), {
      reviseNode,
      behaviours: {
        a: ({ attempt }) => attempt === ONE
          ? requestRevision()
          : { status: 'DONE', conclusion: 'Verified figures', evidence: [], cost: TWO },
      },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('COMPLETED');
    expect(reviseNode).toHaveBeenCalledWith({ program: h.input.program, phaseId: 'p', node: node('a'), request: REVISION });
    expect(h.assignments[1]).toMatchObject({ attempt: TWO, node: { id: 'a', instruction: 'Read the annual report' }, board: [] });
    expect(h.assignments[2]?.context).toEqual({ a: 'Verified figures' });
    expect(result.nodes[0]).toMatchObject({ status: 'DONE', attempt: TWO, cost: THREE });
    expect(result.budget).toMatchObject({ spent: COST + THREE, reserved: ZERO });
    // The revision request leaves the track record alone; only the finished attempt is learned from.
    expect(result.learning.filter(record => record.nodeId === 'a').map(record => record.success)).toEqual([true]);
    expect(result.revisions).toEqual([{ nodeId: 'a', phaseId: 'p', workerId: 'w1', attempt: ONE, outcome: 'ACCEPTED', request: REVISION }]);
    expect(h.events.find(event => event.type === 'node.revised')?.attributes).toMatchObject({ 'synaxis.node.attempt': ONE, 'synaxis.revision.outcome': 'ACCEPTED' });
  });

  it.each([ZERO, ONE])('stops after %i allowed revisions and records the final request', async (limit) => {
    const reviseNode = vi.fn<PlannerPort['reviseNode']>(async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }));
    const h = harness(program([phase('p', [node('a')])]), {
      reviseNode, limits: { maxRevisionsPerNode: limit }, behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('FAILED');
    expect(reviseNode).toHaveBeenCalledTimes(limit);
    expect(h.assignments).toHaveLength(limit + ONE);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'REVISION_LIMIT', attempt: limit + ONE, cost: limit + ONE });
    expect(result.revisions.at(-1)).toMatchObject({ outcome: 'REVISION_LIMIT', request: REVISION });
  });

  it.each([
    ['unknown tool', { tools: ['unknown_tool'] }],
    ['changed task ID', { id: 'replacement' }],
    ['pending dependency', { dependsOn: ['b'] }],
    ['removed approval', { approvalRequired: false }],
  ] satisfies [string, Partial<TaskNode>][])('rejects a revised brief with %s', async (_case, change) => {
    const h = harness(program([phase('p', [node('a', { approvalRequired: true }), node('b')])]), {
      parallel: ONE,
      reviseNode: async ({ node: task }) => ({ ...task, ...change }),
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(h.assignments.filter(assignment => assignment.node.id === 'a')).toHaveLength(ONE);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'REVISION_INVALID', cost: ONE });
    expect(result.nodes[1]?.status).toBe('DONE');
  });

  it('holds back a screened revision request before it can reach the planner', async () => {
    const reviseNode = vi.fn<PlannerPort['reviseNode']>();
    const h = harness(program([phase('p', [node('a')])]), {
      reviseNode,
      screen: text => ({ safe: !text.includes(REVISION.proposedChange) }),
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(reviseNode).not.toHaveBeenCalled();
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'QUARANTINED', cost: ONE });
    expect(result.revisions[0]).toEqual({ nodeId: 'a', phaseId: 'p', workerId: 'w1', outcome: 'QUARANTINED', attempt: ONE });
    expect(result.board.posts).toEqual([]);
  });

  it('fails the task when the revision planner throws', async () => {
    const h = harness(program([phase('p', [node('a')])]), {
      reviseNode: async () => { throw new Error('planner offline'); },
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(result.nodes[0]).toMatchObject({ status: 'FAILED', code: 'REVISION_REFUSED', cost: ONE });
    expect(h.assignments).toHaveLength(ONE);
  });

  it('rechecks control and preserves spending when STOP prevents a retry', async () => {
    const h = harness(program([phase('p', [node('a')])]), {
      control: vi.fn<RunInput['ports']['control']['read']>().mockResolvedValueOnce('CONTINUE').mockResolvedValue('STOP'),
      reviseNode: async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }),
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('STOPPED');
    expect(h.assignments).toHaveLength(ONE);
    expect(result.nodes[0]).toMatchObject({ code: 'RUN_STOPPED', attempt: ONE, cost: ONE });
    expect(result.budget).toMatchObject({ spent: ONE, reserved: ZERO });
  });

  it('asks for approval again before reserving spend on a revised task', async () => {
    const approve = vi.fn<RunInput['ports']['approval']['request']>().mockResolvedValueOnce('APPROVED').mockResolvedValue('DENIED');
    const h = harness(program([phase('p', [node('a', { approvalRequired: true })])]), {
      approve,
      reviseNode: async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }),
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(approve).toHaveBeenCalledTimes(TWO);
    expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'NODE', reason: expect.stringContaining('Read the annual report') }));
    expect(result.nodes[0]).toMatchObject({ status: 'DENIED', code: 'APPROVAL_DENIED', attempt: ONE, cost: ONE });
    expect(h.assignments).toHaveLength(ONE);
  });

  it('reserves budget anew and preserves the first charge when a retry cannot be funded', async () => {
    const h = harness(program([phase('p', [node('a')], { budgetLimit: COST })]), {
      reviseNode: async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }),
      approval: 'DENIED',
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('PAUSED');
    expect(h.assignments).toHaveLength(ONE);
    expect(result.nodes[0]).toMatchObject({ code: 'BUDGET_DENIED', attempt: ONE, cost: ONE });
    expect(result.budget).toMatchObject({ spent: ONE, reserved: ZERO });
  });

  it('asks for approval before running a revised brief that adds a tool or skill', async () => {
    const approve = vi.fn<RunInput['ports']['approval']['request']>().mockResolvedValue('DENIED');
    const h = harness(program([phase('p', [node('a')])]), {
      approve,
      reviseNode: async ({ node: task }) => ({ ...task, tools: ['web_search'], requiredSkills: ['research', 'writing'] }),
      behaviours: { a: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(approve).toHaveBeenCalledTimes(ONE);
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ kind: 'NODE', nodeId: 'a' }));
    expect(result.nodes[0]).toMatchObject({ status: 'DENIED', code: 'APPROVAL_DENIED' });
    expect(h.assignments).toHaveLength(ONE);
  });

  it('does not ask for approval when a revised brief keeps the same tools and skills', async () => {
    const approve = vi.fn<RunInput['ports']['approval']['request']>().mockResolvedValue('APPROVED');
    const h = harness(program([phase('p', [node('a')])]), {
      approve,
      reviseNode: async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }),
      behaviours: { a: ({ attempt }) => attempt === ONE ? requestRevision() : { status: 'DONE', conclusion: 'Done', evidence: [], cost: ONE } },
    });
    const result = await runProgram(h.input);
    expect(approve).not.toHaveBeenCalled();
    expect(result.status).toBe('COMPLETED');
  });

  it('fails a task whose run throws unexpectedly and still finishes the phase', async () => {
    const h = harness(program([phase('p', [node('a'), node('b'), node('c', { dependsOn: ['a'] })])]));
    vi.spyOn(h.input.matcher, 'match').mockImplementationOnce(() => { throw new Error('matcher offline'); });
    const result = await runProgram(h.input);
    expect(result.status).toBe('FAILED');
    expect(result.nodes.find(outcome => outcome.nodeId === 'a')).toMatchObject({ status: 'FAILED', code: 'RUNTIME_ERROR', reason: 'matcher offline' });
    expect(statuses(result)).toMatchObject({ b: 'DONE', c: 'SKIPPED' });
  });

  it('validates overlapping revisions against the latest accepted briefs', async () => {
    const h = harness(program([phase('p', [node('a'), node('b')])]), {
      reviseNode: async ({ node: task }) => ({ ...task, instruction: 'Read the annual report' }),
      behaviours: {
        a: ({ attempt }) => attempt === ONE ? requestRevision() : { status: 'DONE', conclusion: 'a', evidence: [], cost: ONE },
        b: ({ attempt }) => attempt === ONE ? requestRevision() : { status: 'DONE', conclusion: 'b', evidence: [], cost: ONE },
      },
    });
    const result = await runProgram(h.input);
    expect(h.assignments.filter(assignment => assignment.attempt === TWO)).toHaveLength(ONE);
    expect(result.revisions.map(record => record.outcome).sort()).toEqual(['ACCEPTED', 'REVISION_INVALID']);
  });

  it('counts overlapping retries against the shared start limit without leaking reservations', async () => {
    const h = harness(program([phase('p', [node('a'), node('b')])]), {
      limits: { maxNodesPerRun: THREE },
      reviseNode: async ({ node: task }) => ({ ...task, instruction: `Revise ${task.id}` }),
      behaviours: { a: requestRevision, b: requestRevision },
    });
    const result = await runProgram(h.input);
    expect(h.assignments).toHaveLength(THREE);
    expect(result.nodes.some(outcome => outcome.code === 'AGENT_LIMIT')).toBe(true);
    expect(result.budget).toMatchObject({ spent: THREE, reserved: ZERO });
  });

  it('learns from every result and saves the track records', async () => {
    const workers: WorkerProfile[] = [
      { id: 'good', skills: ['research'], maxTier: 'deep', costWeight: ONE, enabled: true },
      { id: 'bad', skills: ['research'], maxTier: 'deep', costWeight: TWO, enabled: true },
    ];
    const h = harness(program([phase('p', [node('a')]), phase('q', [node('b')])]), {
      workers,
      behaviours: { b: assignment => ({ status: assignment.workerId === 'good' ? 'DONE' : 'FAILED', conclusion: 'b', evidence: [], cost: ONE }) },
    });
    const result = await runProgram(h.input);
    expect(result.learning).toEqual([
      { nodeId: 'a', workerId: 'good', skills: ['research'], success: true },
      { nodeId: 'b', workerId: 'bad', skills: ['research'], success: false },
    ]);
    expect(h.saved).toEqual([[
      { workerId: 'bad', skill: 'research', trials: ONE, successes: ZERO },
      { workerId: 'good', skill: 'research', trials: ONE, successes: ONE },
    ]]);
  });

  it('finishes the run even when track records cannot be saved, and says so', async () => {
    const result = await runProgram(harness(program([phase('p', [node('a')])]), { saveFails: true }).input);
    expect(result.status).toBe('COMPLETED');
    expect(result.reasons[0]).toContain('could not be saved');
  });

  it('returns a read-only result with every task in plan order', async () => {
    const result = await runProgram(harness(program([phase('p', [node('b'), node('a')])])).input);
    expect(result.nodes.map(outcome => outcome.nodeId)).toEqual(['b', 'a']);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.nodes)).toBe(true);
    expect(result.finishedAt).toBeGreaterThan(result.startedAt);
  });
});

describe('Synaxis integration gate', () => {
  const initial = program([phase('initial', [node('a')])], { topology: 'SINGLE' });
  const gather = phase('recover', [node('b', { dependsOn: ['a'], contextFrom: ['a'] })], { kind: 'GATHER', blind: true, budgetLimit: COST });
  const passed = { pass: true, problems: [], reopen: false, answer: 'The annual figures are verified.' };
  const needsEvidence = { pass: false, problems: [INTEGRATION_PROBLEM], reopen: true, answer: 'Unverified draft' };

  it('returns a screened answer after the initial phases finish', async () => {
    const integrate = vi.fn<VerifierPort['integrate']>().mockResolvedValue(passed);
    const h = harness(initial, { integrate });
    const result = await runProgram(h.input);
    expect(result).toMatchObject({ status: 'COMPLETED', answer: passed.answer, reopens: ZERO });
    expect(integrate).toHaveBeenCalledExactlyOnceWith({ goal: initial.goal, board: result.board.posts });
    expect(h.events.at(-2)?.type).toBe('integration.checked');
  });

  it('adds a recovery phase to a single-agent run and verifies the expanded evidence', async () => {
    const integrate = vi.fn<VerifierPort['integrate']>().mockResolvedValueOnce(needsEvidence).mockResolvedValueOnce(passed);
    const reopen = vi.fn<PlannerPort['reopen']>().mockResolvedValue(gather);
    const h = harness(initial, { integrate, reopen });
    const result = await runProgram(h.input);
    expect(result).toMatchObject({ status: 'COMPLETED', answer: passed.answer, reopens: ONE });
    expect(result.integrationChecks).toEqual([
      { pass: false, problems: [INTEGRATION_PROBLEM], reopen: true },
      { pass: true, problems: [], reopen: false },
    ]);
    expect(reopen).toHaveBeenCalledExactlyOnceWith({
      program: initial, problems: [INTEGRATION_PROBLEM], board: [expect.objectContaining({ nodeId: 'a' })],
    });
    expect(integrate).toHaveBeenCalledTimes(TWO);
    expect(integrate).toHaveBeenLastCalledWith({ goal: initial.goal, board: result.board.posts });
    expect(result.nodes.map(outcome => outcome.nodeId)).toEqual(['a', 'b']);
    expect(h.assignments[1]).toMatchObject({ context: { a: 'Conclusion of a' }, board: [expect.objectContaining({ nodeId: 'a' })] });
    expect(result.budget).toMatchObject({ spent: TWO * COST, reserved: ZERO });
    expect(h.events.filter(event => event.type === 'integration.checked' || event.type === 'integration.reopened').map(event => event.type))
      .toEqual(['integration.checked', 'integration.reopened', 'integration.checked']);
  });

  it.each([ZERO, ONE])('fails with the verifier problems when %i allowed reopens are exhausted', async (limit) => {
    const integrate = vi.fn<VerifierPort['integrate']>().mockResolvedValue(needsEvidence);
    const reopen = vi.fn<PlannerPort['reopen']>().mockResolvedValue(gather);
    const result = await runProgram(harness(initial, { integrate, reopen, limits: { maxReopens: limit } }).input);
    expect(result).toMatchObject({ status: 'FAILED', reopens: limit });
    expect(result.answer).toBeUndefined();
    expect(result.reasons).toContain(INTEGRATION_PROBLEM);
    expect(result.reasons.some(reason => reason.includes('reopen limit'))).toBe(true);
    expect(reopen).toHaveBeenCalledTimes(limit);
    expect(integrate).toHaveBeenCalledTimes(limit + ONE);
  });

  it('fails without calling the planner when the verifier does not request a reopen', async () => {
    const reopen = vi.fn<PlannerPort['reopen']>();
    const h = harness(initial, { integrate: async () => ({ ...needsEvidence, reopen: false }), reopen });
    const result = await runProgram(h.input);
    expect(result.status).toBe('FAILED');
    expect(result.reasons).toContain(INTEGRATION_PROBLEM);
    expect(result.answer).toBeUndefined();
    expect(reopen).not.toHaveBeenCalled();
  });

  it.each([
    ['non-gather phase', { ...gather, kind: 'BUILD' }],
    ['duplicate task ID', { ...gather, nodes: [node('a')] }],
    ['unknown tool', { ...gather, nodes: [node('b', { tools: ['unknown_tool'] })] }],
    ['multi-task single-agent recovery', { ...gather, nodes: [node('b'), node('c')] }],
  ] satisfies [string, Phase][])('rejects a recovery proposal with %s before running any new task', async (_case, proposed) => {
    const h = harness(initial, { integrate: async () => needsEvidence, reopen: async () => proposed });
    const result = await runProgram(h.input);
    expect(result).toMatchObject({ status: 'FAILED', reopens: ZERO });
    expect(result.reasons).toContain(INTEGRATION_PROBLEM);
    expect(h.assignments).toHaveLength(ONE);
  });

  it('enforces the recovery phase budget before a new worker starts', async () => {
    const integrate = vi.fn<VerifierPort['integrate']>().mockResolvedValue(needsEvidence);
    const h = harness(initial, { integrate, reopen: async () => ({ ...gather, budgetLimit: ZERO }), approval: 'DENIED' });
    const result = await runProgram(h.input);
    expect(result).toMatchObject({ status: 'PAUSED', reopens: ONE, budget: { spent: COST, reserved: ZERO } });
    expect(result.budget.phases).toContainEqual({ phaseId: 'recover', limit: ZERO, spent: ZERO, reserved: ZERO });
    expect(result.nodes[1]).toMatchObject({ status: 'NOT_STARTED', code: 'BUDGET_DENIED' });
    expect(h.assignments).toHaveLength(ONE);
    expect(integrate).toHaveBeenCalledTimes(ONE);
  });

  it('keeps the original evidence when control stops a recovery task', async () => {
    const control = vi.fn<RunInput['ports']['control']['read']>().mockResolvedValueOnce('CONTINUE').mockResolvedValue('STOP');
    const h = harness(initial, { control, integrate: async () => needsEvidence, reopen: async () => gather });
    const result = await runProgram(h.input);
    expect(result.status).toBe('STOPPED');
    expect(result.board.posts.map(post => post.nodeId)).toEqual(['a']);
    expect(result.nodes[1]).toMatchObject({ status: 'NOT_STARTED', code: 'RUN_STOPPED' });
  });

  it.each([passed, needsEvidence])('withholds verifier text that fails screening', async (verdict) => {
    const reopen = vi.fn<PlannerPort['reopen']>();
    const h = harness(initial, {
      integrate: async () => verdict,
      reopen,
      screen: text => ({ safe: text === 'Conclusion of a\ntest: a' }),
    });
    const result = await runProgram(h.input);
    expect(result.status).toBe('FAILED');
    expect(result.answer).toBeUndefined();
    expect(result.integrationChecks).toEqual([]);
    expect(result.reasons).toEqual(['The verifier response did not pass screening.']);
    expect(reopen).not.toHaveBeenCalled();
  });

  it('fails closed when the verifier throws or the planner declines', async () => {
    const failedCheck = harness(initial, { integrate: async () => { throw new Error('Verifier offline'); } });
    const refusedReopen = harness(initial, { integrate: async () => needsEvidence, reopen: async () => undefined });
    expect(await runProgram(failedCheck.input)).toMatchObject({ status: 'FAILED', reasons: ['The verifier could not check the answer.'] });
    expect(await runProgram(refusedReopen.input)).toMatchObject({
      status: 'FAILED', reasons: ['The planner declined to reopen gathering.', INTEGRATION_PROBLEM],
    });
  });
});
