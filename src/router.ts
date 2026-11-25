/**
 * Noct Synaxis: the router. Decides whether one agent or a team should do the work,
 * before anything is planned, and says why in plain words.
 *
 * The defaults follow "Towards a Science of Scaling Agent Systems" (Kim et al., 2026):
 * teams gained on tasks that split into independent parts, lost 39-70% on step-by-step
 * tasks, gave diminishing returns once a single agent scored above about 45%, and paid an
 * overhead on tool-heavy work. They are starting points the host can change, not laws.
 */
import type { Topology } from './types.js';

/**
 * Measurable facts about a task, estimated by the host before planning.
 * Every field is a plain number or flag, so each decision can be checked and logged.
 */
export interface TaskSignals {
  /** How many sub-problems the task splits into. 1 means it does not split. */
  readonly subtaskCount: number;
  /** Share of those sub-problems that can run without each other's results (0 to 1). */
  readonly independence: number;
  /** The longest chain of sub-problems that must happen in order. */
  readonly sequentialDepth: number;
  /** Share of the work that is tool calls rather than reasoning (0 to 1). */
  readonly toolIntensity: number;
  /** Estimated chance a single agent gets this right on its own (0 to 1). Leave out when unknown. */
  readonly singleAgentBaseline?: number;
  /** The sub-problems need different skill sets. */
  readonly distinctSkills: boolean;
}

export interface RouterThresholds {
  /** At or above this single-agent estimate, coordination stops paying. */
  readonly saturationBaseline: number;
  /** Minimum independence for running sub-problems in parallel. */
  readonly minIndependence: number;
  /** When the longest chain is more than this share of all sub-problems, the task counts as step-by-step. */
  readonly maxSequentialShare: number;
  /** Above this many parallel sub-problems, use a swarm. */
  readonly swarmAbove: number;
  /** Above this tool share, the parallel width is cut to limit coordination overhead. */
  readonly toolHeavyAbove: number;
  /** Divisor applied to the width of tool-heavy work. */
  readonly toolHeavyWidthDivisor: number;
  /** The smallest width a parallel topology may have. */
  readonly minParallelWidth: number;
}

const SATURATION_BASELINE = 0.45;
const MIN_INDEPENDENCE = 0.6;
const MAX_SEQUENTIAL_SHARE = 0.5;
const SWARM_ABOVE = 16;
const TOOL_HEAVY_ABOVE = 0.7;
const TOOL_HEAVY_WIDTH_DIVISOR = 2;
const MIN_PARALLEL_WIDTH = 2;

const PERCENT = 100;
const RATIO_DECIMALS = 2;
const SINGLE_WIDTH = 1;
const MIN_COUNT = 1;

export const DEFAULT_THRESHOLDS: RouterThresholds = Object.freeze({
  saturationBaseline: SATURATION_BASELINE,
  minIndependence: MIN_INDEPENDENCE,
  maxSequentialShare: MAX_SEQUENTIAL_SHARE,
  swarmAbove: SWARM_ABOVE,
  toolHeavyAbove: TOOL_HEAVY_ABOVE,
  toolHeavyWidthDivisor: TOOL_HEAVY_WIDTH_DIVISOR,
  minParallelWidth: MIN_PARALLEL_WIDTH,
});

export interface RouteDecision {
  readonly topology: Topology;
  /** Suggested number of nodes running at once in the widest phase. */
  readonly width: number;
  readonly reasons: readonly string[];
}

/** A share between 0 and 1. Anything that is not a finite number counts as 0. */
function share(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** A whole count of at least 1. Anything that is not a finite number takes the fallback. */
function count(value: number, fallback: number = MIN_COUNT): number {
  return Number.isFinite(value) ? Math.max(MIN_COUNT, Math.floor(value)) : fallback;
}

function percent(value: number): string {
  return `${Math.round(value * PERCENT)}%`;
}

function single(reasons: readonly string[]): RouteDecision {
  return { topology: 'SINGLE', width: SINGLE_WIDTH, reasons };
}

/** Pick the topology that fits the task's structure. When in doubt, it picks a single agent. */
export function routeTask(signals: TaskSignals, thresholds: RouterThresholds = DEFAULT_THRESHOLDS): RouteDecision {
  const subtasks = count(signals.subtaskCount);
  if (subtasks === MIN_COUNT) return single(['The task does not split into sub-problems.']);

  const independence = share(signals.independence);
  // An unreadable chain length counts as fully step-by-step: when in doubt, one agent.
  const depth = Math.min(subtasks, count(signals.sequentialDepth, subtasks));
  const sequentialShare = depth / subtasks;
  if (independence < thresholds.minIndependence || sequentialShare > thresholds.maxSequentialShare) {
    const why = `Mostly step-by-step (independence ${independence.toFixed(RATIO_DECIMALS)}, chain of ${depth} out of ${subtasks}); parallel agents lose accuracy on step-by-step work.`;
    if (signals.distinctSkills) {
      return { topology: 'PIPELINE', width: SINGLE_WIDTH, reasons: [why, 'The steps need different skills, so the work is handed on in order.'] };
    }
    return single([why]);
  }

  if (signals.singleAgentBaseline !== undefined && !signals.distinctSkills) {
    const baseline = share(signals.singleAgentBaseline);
    if (baseline >= thresholds.saturationBaseline) {
      return single([`A single agent is already estimated at ${percent(baseline)}; teams give diminishing returns from ${percent(thresholds.saturationBaseline)} up.`]);
    }
  }

  const reasons: string[] = [];
  const parallel = Math.max(thresholds.minParallelWidth, Math.round(subtasks * independence));
  let width = parallel;
  const toolIntensity = share(signals.toolIntensity);
  if (toolIntensity > thresholds.toolHeavyAbove) {
    width = Math.max(thresholds.minParallelWidth, Math.ceil(parallel / thresholds.toolHeavyWidthDivisor));
    reasons.push(`Tool-heavy (${percent(toolIntensity)} tool calls), so the width is cut from ${parallel} to ${width} to limit coordination overhead.`);
  }

  if (width > thresholds.swarmAbove) {
    reasons.push(`${width} independent sub-problems: a swarm, each agent with its own isolated context.`);
    return { topology: 'SWARM', width, reasons };
  }
  reasons.push(`${width} independent sub-problems: a parallel fan-out.`);
  return { topology: 'FANOUT', width, reasons };
}
