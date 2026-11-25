/**
 * Noct Synaxis: the program validator. Every plan is checked before anything runs.
 * Errors reject the plan; warnings are reported and the plan may still run.
 * An invalid program can never reach the runtime.
 */
import { clampLimits, type SynaxisLimits } from './limits.js';
import type { ModelTier, Phase, TaskNode, WorkflowProgram } from './types.js';

export type ValidationErrorCode =
  | 'EMPTY_GOAL'
  | 'NO_PHASES'
  | 'EMPTY_PHASE'
  | 'BLANK_ID'
  | 'DUPLICATE_PHASE_ID'
  | 'DUPLICATE_NODE_ID'
  | 'BLANK_INSTRUCTION'
  | 'NO_SKILLS'
  | 'UNKNOWN_MODEL_TIER'
  | 'UNKNOWN_TOOL'
  | 'SELF_DEPENDENCY'
  | 'UNKNOWN_DEPENDENCY'
  | 'LATER_PHASE_DEPENDENCY'
  | 'UNKNOWN_CONTEXT'
  | 'LATER_PHASE_CONTEXT'
  | 'CONTEXT_NOT_AWAITED'
  | 'CYCLE'
  | 'TOO_MANY_NODES_IN_PHASE'
  | 'TOO_MANY_NODES'
  | 'TOO_DEEP'
  | 'BAD_ESTIMATE'
  | 'BAD_PHASE_BUDGET'
  | 'PHASE_BUDGET_ABOVE_RUN'
  | 'DUPLICATE_TASK'
  | 'SINGLE_NOT_ONE_NODE';

export type ValidationWarningCode =
  | 'SERIAL_COLLAPSE'
  | 'PIPELINE_HAS_PARALLEL'
  | 'PHASE_ESTIMATE_OVER_CAP'
  | 'RUN_ESTIMATE_OVER_BUDGET';

export interface ValidationIssue<Code extends string> {
  readonly code: Code;
  readonly message: string;
  readonly phaseId?: string;
  readonly nodeId?: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly ValidationIssue<ValidationErrorCode>[];
  readonly warnings: readonly ValidationIssue<ValidationWarningCode>[];
}

export interface ValidationContext {
  readonly limits: SynaxisLimits;
  /** Every tool the host can actually run. Anything else is refused. */
  readonly knownTools: ReadonlySet<string>;
  /** Nesting depth of this run: 1 for a top-level run, 2 for a lead's run over its specialists. */
  readonly depth?: number;
  /** The run's whole budget, in whole minor units. Leave out when the host sets none. */
  readonly runBudget?: number;
}

const MODEL_TIERS: ReadonlySet<ModelTier> = new Set<ModelTier>(['fast', 'standard', 'deep']);
const TOP_LEVEL_DEPTH = 1;
const SINGLE_NODE_COUNT = 1;
const CHAIN_WIDTH = 1;

interface NodeLocation {
  readonly phaseIndex: number;
  readonly phaseId: string;
}

/** True for whole, non-negative, finite amounts of money in minor units. */
function isMoney(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

/**
 * Instructions that differ only in case or spacing count as the same task.
 * The pattern matches any run of whitespace, e.g. "  " or "\t\n" in "Read  the\tlog";
 * it does not match "a" or "-". Try it: https://regex101.com/?regex=%5Cs%2B&testString=Read%20%20the%09log&flavor=javascript
 */
const WHITESPACE_RUN = /\s+/g;

function normalised(instruction: string): string {
  return instruction.trim().replace(WHITESPACE_RUN, ' ').toLowerCase();
}

/**
 * The dependency level of each node inside one phase (0 = no same-phase dependency).
 * Returns undefined when the phase has a cycle.
 */
export function phaseLevels(phase: Phase): Map<string, number> | undefined {
  const inPhase = new Map(phase.nodes.map(node => [node.id, node]));
  const levels = new Map<string, number>();
  const visiting = new Set<string>();

  const levelOf = (node: TaskNode): number | undefined => {
    const known = levels.get(node.id);
    if (known !== undefined) return known;
    if (visiting.has(node.id)) return undefined;
    visiting.add(node.id);
    const level = node.dependsOn.reduce<number | undefined>((current, dependencyId) => {
      if (current === undefined) return undefined;
      const dependency = inPhase.get(dependencyId);
      if (!dependency || dependency.id === node.id) return current;
      const dependencyLevel = levelOf(dependency);
      return dependencyLevel === undefined ? undefined : Math.max(current, dependencyLevel + 1);
    }, 0);
    visiting.delete(node.id);
    if (level !== undefined) levels.set(node.id, level);
    return level;
  };

  return phase.nodes.every(node => levelOf(node) !== undefined) ? levels : undefined;
}

/** The most nodes that sit on the same dependency level, i.e. that can run at once. */
export function phaseWidth(levels: Map<string, number>): number {
  const perLevel = [...levels.values()].reduce(
    (counts, level) => counts.set(level, (counts.get(level) ?? 0) + 1),
    new Map<number, number>(),
  );
  return Math.max(0, ...perLevel.values());
}

/** Check a program before it runs. */
export function validateProgram(program: WorkflowProgram, context: ValidationContext): ValidationResult {
  const limits = clampLimits(context.limits);
  const errors: ValidationIssue<ValidationErrorCode>[] = [];
  const warnings: ValidationIssue<ValidationWarningCode>[] = [];
  const error = (issue: ValidationIssue<ValidationErrorCode>): void => { errors.push(issue); };
  const warn = (issue: ValidationIssue<ValidationWarningCode>): void => { warnings.push(issue); };

  if (isBlank(program.goal)) error({ code: 'EMPTY_GOAL', message: 'The program has no goal.' });
  if (program.phases.length === 0) error({ code: 'NO_PHASES', message: 'The program has no phases.' });

  const depth = context.depth ?? TOP_LEVEL_DEPTH;
  if (!Number.isInteger(depth) || depth < TOP_LEVEL_DEPTH || depth > limits.maxDepth) {
    error({ code: 'TOO_DEEP', message: `This run is nested ${depth} levels deep; the limit is ${limits.maxDepth}.` });
  }

  const runBudget = context.runBudget;
  if (runBudget !== undefined && !isMoney(runBudget)) {
    error({ code: 'BAD_PHASE_BUDGET', message: `The run budget (${runBudget}) must be a whole, non-negative amount.` });
  }

  // Pass 1: ids, locations and per-node fields.
  const locations = new Map<string, NodeLocation>();
  const phaseIds = new Set<string>();
  let totalNodes = 0;
  let totalEstimate = 0;

  program.phases.forEach((phase, phaseIndex) => {
    const phaseId = phase.id;
    if (isBlank(phaseId)) error({ code: 'BLANK_ID', message: `Phase ${phaseIndex + 1} has no id.` });
    else if (phaseIds.has(phaseId)) error({ code: 'DUPLICATE_PHASE_ID', message: `Two phases share the id "${phaseId}".`, phaseId });
    phaseIds.add(phaseId);

    if (phase.nodes.length === 0) error({ code: 'EMPTY_PHASE', message: `Phase "${phaseId}" has no tasks.`, phaseId });
    if (phase.nodes.length > limits.maxNodesPerPhase) {
      error({ code: 'TOO_MANY_NODES_IN_PHASE', message: `Phase "${phaseId}" has ${phase.nodes.length} tasks; the limit is ${limits.maxNodesPerPhase}.`, phaseId });
    }
    if (phase.budgetLimit !== undefined) {
      if (!isMoney(phase.budgetLimit)) {
        error({ code: 'BAD_PHASE_BUDGET', message: `Phase "${phaseId}" has an invalid budget cap (${phase.budgetLimit}).`, phaseId });
      } else if (runBudget !== undefined && isMoney(runBudget) && phase.budgetLimit > runBudget) {
        error({ code: 'PHASE_BUDGET_ABOVE_RUN', message: `Phase "${phaseId}" caps spend at ${phase.budgetLimit}, above the run budget of ${runBudget}.`, phaseId });
      }
    }

    const instructions = new Map<string, string>();
    let phaseEstimate = 0;
    phase.nodes.forEach(node => {
      totalNodes += 1;
      const nodeId = node.id;
      if (isBlank(nodeId)) error({ code: 'BLANK_ID', message: `A task in phase "${phaseId}" has no id.`, phaseId });
      else if (locations.has(nodeId)) error({ code: 'DUPLICATE_NODE_ID', message: `Two tasks share the id "${nodeId}".`, phaseId, nodeId });
      else locations.set(nodeId, { phaseIndex, phaseId });

      if (isBlank(node.instruction)) {
        error({ code: 'BLANK_INSTRUCTION', message: `Task "${nodeId}" has no instruction.`, phaseId, nodeId });
      } else {
        const key = normalised(node.instruction);
        const twin = instructions.get(key);
        if (twin !== undefined) {
          error({ code: 'DUPLICATE_TASK', message: `Tasks "${twin}" and "${nodeId}" in phase "${phaseId}" have the same instruction; splitting work into identical pieces is fake parallelism.`, phaseId, nodeId });
        } else {
          instructions.set(key, nodeId);
        }
      }
      if (node.requiredSkills.filter(skill => !isBlank(skill)).length === 0) {
        error({ code: 'NO_SKILLS', message: `Task "${nodeId}" names no skills, so no worker can be matched to it.`, phaseId, nodeId });
      }
      if (!MODEL_TIERS.has(node.modelTier)) {
        error({ code: 'UNKNOWN_MODEL_TIER', message: `Task "${nodeId}" asks for an unknown model tier "${String(node.modelTier)}".`, phaseId, nodeId });
      }
      node.tools
        .filter(tool => !context.knownTools.has(tool))
        .forEach(tool => error({ code: 'UNKNOWN_TOOL', message: `Task "${nodeId}" uses the unknown tool "${tool}".`, phaseId, nodeId }));
      if (!isMoney(node.estimatedCost)) {
        error({ code: 'BAD_ESTIMATE', message: `Task "${nodeId}" has an invalid cost estimate (${node.estimatedCost}); it must be a whole, non-negative amount.`, phaseId, nodeId });
      } else {
        phaseEstimate += node.estimatedCost;
      }
    });
    totalEstimate += phaseEstimate;
    if (phase.budgetLimit !== undefined && isMoney(phase.budgetLimit) && phaseEstimate > phase.budgetLimit) {
      warn({ code: 'PHASE_ESTIMATE_OVER_CAP', message: `Phase "${phaseId}" is estimated at ${phaseEstimate}, over its cap of ${phase.budgetLimit}; it will have to ask for more.`, phaseId });
    }
  });

  if (totalNodes > limits.maxNodesPerRun) {
    error({ code: 'TOO_MANY_NODES', message: `The program has ${totalNodes} tasks; the limit for one run is ${limits.maxNodesPerRun}.` });
  }
  if (program.topology === 'SINGLE' && totalNodes !== SINGLE_NODE_COUNT) {
    error({ code: 'SINGLE_NOT_ONE_NODE', message: `A single-agent program must have exactly one task; this one has ${totalNodes}.` });
  }
  if (runBudget !== undefined && isMoney(runBudget) && totalEstimate > runBudget) {
    warn({ code: 'RUN_ESTIMATE_OVER_BUDGET', message: `The program is estimated at ${totalEstimate}, over the run budget of ${runBudget}; it will have to ask for more.` });
  }

  // Pass 2: references between tasks, then the shape of each phase.
  let everyPhaseIsChain = program.phases.length > 0;
  program.phases.forEach((phase, phaseIndex) => {
    const phaseId = phase.id;
    phase.nodes.forEach(node => {
      const nodeId = node.id;
      node.dependsOn.forEach(dependencyId => {
        if (dependencyId === nodeId) {
          error({ code: 'SELF_DEPENDENCY', message: `Task "${nodeId}" depends on itself.`, phaseId, nodeId });
          return;
        }
        const target = locations.get(dependencyId);
        if (!target) error({ code: 'UNKNOWN_DEPENDENCY', message: `Task "${nodeId}" depends on "${dependencyId}", which does not exist.`, phaseId, nodeId });
        else if (target.phaseIndex > phaseIndex) error({ code: 'LATER_PHASE_DEPENDENCY', message: `Task "${nodeId}" depends on "${dependencyId}", which is in the later phase "${target.phaseId}".`, phaseId, nodeId });
      });
      node.contextFrom.forEach(sourceId => {
        const source = locations.get(sourceId);
        if (!source || sourceId === nodeId) {
          error({ code: 'UNKNOWN_CONTEXT', message: `Task "${nodeId}" asks for the conclusion of "${sourceId}", which is not another task in this program.`, phaseId, nodeId });
        } else if (source.phaseIndex > phaseIndex) {
          error({ code: 'LATER_PHASE_CONTEXT', message: `Task "${nodeId}" asks for the conclusion of "${sourceId}", which only runs in the later phase "${source.phaseId}".`, phaseId, nodeId });
        } else if (source.phaseIndex === phaseIndex && !node.dependsOn.includes(sourceId)) {
          error({ code: 'CONTEXT_NOT_AWAITED', message: `Task "${nodeId}" needs the conclusion of "${sourceId}" in the same phase, so it must also depend on it.`, phaseId, nodeId });
        }
      });
    });

    const levels = phaseLevels(phase);
    if (!levels) {
      error({ code: 'CYCLE', message: `The tasks in phase "${phaseId}" depend on each other in a loop.`, phaseId });
      everyPhaseIsChain = false;
      return;
    }
    const width = phaseWidth(levels);
    if (width > CHAIN_WIDTH) everyPhaseIsChain = false;
    if (program.topology === 'PIPELINE' && width > CHAIN_WIDTH) {
      warn({ code: 'PIPELINE_HAS_PARALLEL', message: `Phase "${phaseId}" runs ${width} tasks at once, but the program was routed as a step-by-step pipeline.`, phaseId });
    }
  });

  if ((program.topology === 'FANOUT' || program.topology === 'SWARM') && everyPhaseIsChain) {
    warn({ code: 'SERIAL_COLLAPSE', message: `The program was routed as ${program.topology}, but every phase runs one task at a time; the team would work as a single agent.` });
  }

  return { ok: errors.length === 0, errors, warnings };
}
