import { describe, expect, it } from 'vitest';
import {
  HIVE_DEFAULT_LIMITS,
  PRODUCT_CEILING,
  clampLimits,
  validateProgram,
  type Phase,
  type TaskNode,
  type ValidationContext,
  type ValidationErrorCode,
  type ValidationWarningCode,
  type WorkflowProgram,
} from '../src/index';

const COST = 10;
const SMALL_CAP = 15;
const RUN_BUDGET = 100;
const TINY_BUDGET = 5;
const OVER_RUN_BUDGET = 150;
const NEGATIVE_COST = -1;
const FRACTIONAL_COST = 2.5;
const NESTED_DEPTH = 2;
const TOO_DEEP = 3;
const ZERO = 0;
const ONE_NODE_LIMIT = 1;
const HUGE = 1_000_000;
// Hive defaults from master blueprint section 8.
const BLUEPRINT_NODES_PER_RUN = 24;
const BLUEPRINT_PARALLEL_NODES = 4;
const BLUEPRINT_NODES_PER_PHASE = 12;
const BLUEPRINT_DEPTH = 2;

const context: ValidationContext = {
  limits: HIVE_DEFAULT_LIMITS,
  knownTools: new Set(['web_search', 'repo_read']),
  runBudget: RUN_BUDGET,
};

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    instruction: `Research part ${id}`,
    requiredSkills: ['research'],
    dependsOn: [],
    contextFrom: [],
    tools: ['web_search'],
    modelTier: 'standard',
    estimatedCost: COST,
    ...overrides,
  };
}

function phase(id: string, nodes: TaskNode[], overrides: Partial<Phase> = {}): Phase {
  return { id, title: id, kind: 'GENERAL', nodes, ...overrides };
}

/** A sound fan-out: two blind searchers, then one writer that reads both conclusions. */
function goodProgram(overrides: Partial<WorkflowProgram> = {}): WorkflowProgram {
  return {
    id: 'run-1',
    goal: 'Compare two suppliers',
    topology: 'FANOUT',
    phases: [
      phase('gather', [node('a'), node('b')], { kind: 'GATHER', blind: true }),
      phase('write', [node('w', { instruction: 'Write the comparison', contextFrom: ['a', 'b'], requiredSkills: ['writing'] })], { kind: 'INTEGRATE' }),
    ],
    ...overrides,
  };
}

function errorCodes(program: WorkflowProgram, ctx: ValidationContext = context): ValidationErrorCode[] {
  return validateProgram(program, ctx).errors.map(issue => issue.code);
}

function warningCodes(program: WorkflowProgram, ctx: ValidationContext = context): ValidationWarningCode[] {
  return validateProgram(program, ctx).warnings.map(issue => issue.code);
}

describe('Synaxis program validator', () => {
  it('accepts a sound program with no warnings', () => {
    expect(validateProgram(goodProgram(), context)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('accepts a nested lead run inside the depth limit', () => {
    expect(validateProgram(goodProgram(), { ...context, depth: NESTED_DEPTH }).ok).toBe(true);
  });

  it('refuses a program with no goal or no phases', () => {
    expect(errorCodes(goodProgram({ goal: '  ' }))).toContain('EMPTY_GOAL');
    expect(errorCodes(goodProgram({ phases: [] }))).toContain('NO_PHASES');
  });

  it('refuses an empty phase', () => {
    expect(errorCodes(goodProgram({ phases: [phase('empty', [])] }))).toContain('EMPTY_PHASE');
  });

  it('refuses blank and duplicate ids', () => {
    expect(errorCodes(goodProgram({ phases: [phase(' ', [node('a')])] }))).toContain('BLANK_ID');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('')])] }))).toContain('BLANK_ID');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a')]), phase('p', [node('b')])] }))).toContain('DUPLICATE_PHASE_ID');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a')]), phase('q', [node('a', { instruction: 'Other' })])] }))).toContain('DUPLICATE_NODE_ID');
  });

  it('refuses a task with no instruction, no skills or an unknown model tier', () => {
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { instruction: '' })])] }))).toContain('BLANK_INSTRUCTION');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { requiredSkills: [' '] })])] }))).toContain('NO_SKILLS');
    const badTier = { ...node('a'), modelTier: 'huge' } as unknown as TaskNode;
    expect(errorCodes(goodProgram({ phases: [phase('p', [badTier])] }))).toContain('UNKNOWN_MODEL_TIER');
  });

  it('refuses tools the host cannot run', () => {
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { tools: ['deploy_prod'] })])] }))).toContain('UNKNOWN_TOOL');
  });

  it('refuses bad dependencies', () => {
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { dependsOn: ['a'] })])] }))).toContain('SELF_DEPENDENCY');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { dependsOn: ['ghost'] })])] }))).toContain('UNKNOWN_DEPENDENCY');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { dependsOn: ['b'] })]), phase('q', [node('b')])] }))).toContain('LATER_PHASE_DEPENDENCY');
  });

  it('refuses bad context routing', () => {
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { contextFrom: ['ghost'] })])] }))).toContain('UNKNOWN_CONTEXT');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { contextFrom: ['a'] })])] }))).toContain('UNKNOWN_CONTEXT');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { contextFrom: ['b'] })]), phase('q', [node('b')])] }))).toContain('LATER_PHASE_CONTEXT');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a'), node('b', { contextFrom: ['a'] })])] }))).toContain('CONTEXT_NOT_AWAITED');
  });

  it('allows same-phase context when the task waits for it', () => {
    const program = goodProgram({ phases: [phase('p', [node('a'), node('b', { contextFrom: ['a'], dependsOn: ['a'] })])] });
    expect(errorCodes(program)).toEqual([]);
  });

  it('refuses a dependency loop inside a phase', () => {
    const program = goodProgram({ phases: [phase('p', [node('a', { dependsOn: ['b'] }), node('b', { dependsOn: ['a'] })])] });
    expect(errorCodes(program)).toContain('CYCLE');
  });

  it('refuses a dependency loop even when the task also depends on an independent node', () => {
    const program = goodProgram({ phases: [phase('p', [
      node('a', { dependsOn: ['b', 'c'] }), node('b', { dependsOn: ['a'] }), node('c'),
    ])] });
    expect(errorCodes(program)).toEqual(['CYCLE']);
  });

  it('enforces the size and depth limits', () => {
    const oneNode = { ...HIVE_DEFAULT_LIMITS, maxNodesPerPhase: ONE_NODE_LIMIT };
    expect(errorCodes(goodProgram(), { ...context, limits: oneNode })).toContain('TOO_MANY_NODES_IN_PHASE');
    const oneRun = { ...HIVE_DEFAULT_LIMITS, maxNodesPerRun: ONE_NODE_LIMIT };
    expect(errorCodes(goodProgram(), { ...context, limits: oneRun })).toContain('TOO_MANY_NODES');
    expect(errorCodes(goodProgram(), { ...context, depth: TOO_DEEP })).toContain('TOO_DEEP');
    expect(errorCodes(goodProgram(), { ...context, depth: ZERO })).toContain('TOO_DEEP');
  });

  it('refuses invalid money', () => {
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { estimatedCost: NEGATIVE_COST })])] }))).toContain('BAD_ESTIMATE');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a', { estimatedCost: FRACTIONAL_COST })])] }))).toContain('BAD_ESTIMATE');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a')], { budgetLimit: NEGATIVE_COST })] }))).toContain('BAD_PHASE_BUDGET');
    expect(errorCodes(goodProgram(), { ...context, runBudget: FRACTIONAL_COST })).toContain('BAD_PHASE_BUDGET');
    expect(errorCodes(goodProgram({ phases: [phase('p', [node('a')], { budgetLimit: OVER_RUN_BUDGET })] }))).toContain('PHASE_BUDGET_ABOVE_RUN');
  });

  it('refuses identical tasks split across a phase as fake parallelism', () => {
    const program = goodProgram({ phases: [phase('p', [node('a', { instruction: 'Check the log' }), node('b', { instruction: '  check   THE log ' })])] });
    const result = validateProgram(program, context);
    expect(result.errors.map(issue => issue.code)).toContain('DUPLICATE_TASK');
    expect(result.errors.find(issue => issue.code === 'DUPLICATE_TASK')?.message).toContain('fake parallelism');
  });

  it('allows the same instruction again in a later phase, such as a re-check', () => {
    const program = goodProgram({ phases: [phase('p', [node('a', { instruction: 'Check the log' })]), phase('q', [node('b', { instruction: 'Check the log' })])] });
    expect(errorCodes(program)).not.toContain('DUPLICATE_TASK');
  });

  it('requires exactly one task for a single-agent program', () => {
    expect(errorCodes(goodProgram({ topology: 'SINGLE' }))).toContain('SINGLE_NOT_ONE_NODE');
    expect(errorCodes(goodProgram({ topology: 'SINGLE', phases: [phase('p', [node('a')])] }))).toEqual([]);
  });

  it('warns about serial collapse when a team program runs one task at a time', () => {
    const chain = phase('p', [node('a'), node('b', { dependsOn: ['a'] }), node('c', { dependsOn: ['b'] })]);
    expect(warningCodes(goodProgram({ phases: [chain] }))).toEqual(['SERIAL_COLLAPSE']);
    expect(warningCodes(goodProgram({ topology: 'SWARM', phases: [chain] }))).toEqual(['SERIAL_COLLAPSE']);
    expect(warningCodes(goodProgram({ topology: 'PIPELINE', phases: [chain] }))).toEqual([]);
  });

  it('warns when a pipeline runs tasks in parallel', () => {
    expect(warningCodes(goodProgram({ topology: 'PIPELINE' }))).toEqual(['PIPELINE_HAS_PARALLEL']);
  });

  it('warns when estimates exceed the phase cap or the run budget', () => {
    expect(warningCodes(goodProgram({ phases: [phase('p', [node('a'), node('b')], { budgetLimit: SMALL_CAP })] }))).toContain('PHASE_ESTIMATE_OVER_CAP');
    expect(warningCodes(goodProgram(), { ...context, runBudget: TINY_BUDGET })).toContain('RUN_ESTIMATE_OVER_BUDGET');
  });

  it('reports every problem in one pass with the phase and task named', () => {
    const program = goodProgram({ goal: '', phases: [phase('p', [node('a', { tools: ['nope'], estimatedCost: NEGATIVE_COST })])] });
    const result = validateProgram(program, context);
    expect(result.ok).toBe(false);
    expect(result.errors.map(issue => issue.code)).toEqual(['EMPTY_GOAL', 'UNKNOWN_TOOL', 'BAD_ESTIMATE']);
    expect(result.errors[1]).toMatchObject({ phaseId: 'p', nodeId: 'a' });
  });
});

describe('Synaxis limits', () => {
  it('keeps host limits inside the product ceiling', () => {
    const huge = { ...HIVE_DEFAULT_LIMITS, maxNodesPerRun: HUGE, maxParallelNodes: HUGE };
    expect(clampLimits(huge)).toMatchObject({ maxNodesPerRun: PRODUCT_CEILING.maxNodesPerRun, maxParallelNodes: PRODUCT_CEILING.maxParallelNodes });
  });

  it('drops broken values to the floor so a bad setting can only shrink a run', () => {
    const broken = { ...HIVE_DEFAULT_LIMITS, maxNodesPerRun: Number.NaN, maxReopens: NEGATIVE_COST };
    expect(clampLimits(broken)).toMatchObject({ maxNodesPerRun: ONE_NODE_LIMIT, maxReopens: ZERO });
  });

  it('applies the ceiling inside the validator too', () => {
    const huge = { ...HIVE_DEFAULT_LIMITS, maxDepth: HUGE };
    expect(errorCodes(goodProgram(), { ...context, limits: huge, depth: PRODUCT_CEILING.maxDepth + ONE_NODE_LIMIT })).toContain('TOO_DEEP');
  });

  it('ships the Hive defaults from the blueprint', () => {
    expect(HIVE_DEFAULT_LIMITS).toMatchObject({ maxNodesPerRun: BLUEPRINT_NODES_PER_RUN, maxParallelNodes: BLUEPRINT_PARALLEL_NODES, maxNodesPerPhase: BLUEPRINT_NODES_PER_PHASE, maxDepth: BLUEPRINT_DEPTH });
    expect(Object.isFrozen(HIVE_DEFAULT_LIMITS)).toBe(true);
    expect(Object.isFrozen(PRODUCT_CEILING)).toBe(true);
  });
});
