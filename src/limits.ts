/**
 * Noct Synaxis: run limits. The defaults are deliberately small to keep spend low;
 * the product ceiling is the most any host may set.
 */

export interface SynaxisLimits {
  /** Most nodes one run may start, counting revisions and reopened phases. */
  readonly maxNodesPerRun: number;
  /** Most nodes running at the same time. */
  readonly maxParallelNodes: number;
  /** Most nodes in a single phase. */
  readonly maxNodesPerPhase: number;
  /** Deepest nesting allowed: 1 is a top-level run, 2 is a lead's run over its own specialists. */
  readonly maxDepth: number;
  /** Most revisions one node may ask for. */
  readonly maxRevisionsPerNode: number;
  /** Most times a failed final check may reopen gathering. */
  readonly maxReopens: number;
  /** Longest conclusion passed between agents, in characters. */
  readonly maxConclusionChars: number;
}

const DEFAULT_NODES_PER_RUN = 24;
const DEFAULT_PARALLEL_NODES = 4;
const DEFAULT_NODES_PER_PHASE = 12;
const DEFAULT_DEPTH = 2;
const DEFAULT_REVISIONS_PER_NODE = 2;
const DEFAULT_REOPENS = 2;
const DEFAULT_CONCLUSION_CHARS = 4_000;

const CEILING_NODES_PER_RUN = 1_000;
const CEILING_PARALLEL_NODES = 64;
const CEILING_NODES_PER_PHASE = 300;
const CEILING_DEPTH = 3;
const CEILING_REVISIONS_PER_NODE = 5;
const CEILING_REOPENS = 5;
const CEILING_CONCLUSION_CHARS = 16_000;

/** The floor for every limit: a run can always do at least one of each thing. */
const LIMIT_FLOOR = 1;
/** Revisions and reopens may be switched off entirely. */
const OPTIONAL_FLOOR = 0;

export const DEFAULT_LIMITS: SynaxisLimits = Object.freeze({
  maxNodesPerRun: DEFAULT_NODES_PER_RUN,
  maxParallelNodes: DEFAULT_PARALLEL_NODES,
  maxNodesPerPhase: DEFAULT_NODES_PER_PHASE,
  maxDepth: DEFAULT_DEPTH,
  maxRevisionsPerNode: DEFAULT_REVISIONS_PER_NODE,
  maxReopens: DEFAULT_REOPENS,
  maxConclusionChars: DEFAULT_CONCLUSION_CHARS,
});

export const PRODUCT_CEILING: SynaxisLimits = Object.freeze({
  maxNodesPerRun: CEILING_NODES_PER_RUN,
  maxParallelNodes: CEILING_PARALLEL_NODES,
  maxNodesPerPhase: CEILING_NODES_PER_PHASE,
  maxDepth: CEILING_DEPTH,
  maxRevisionsPerNode: CEILING_REVISIONS_PER_NODE,
  maxReopens: CEILING_REOPENS,
  maxConclusionChars: CEILING_CONCLUSION_CHARS,
});

function bounded(value: number, floor: number, ceiling: number): number {
  if (!Number.isFinite(value)) return floor;
  return Math.min(ceiling, Math.max(floor, Math.floor(value)));
}

/**
 * Keep host-supplied limits inside the product ceiling. A value that is not a finite
 * number drops to the floor, so a broken setting can only make a run smaller.
 */
export function clampLimits(limits: SynaxisLimits): SynaxisLimits {
  return Object.freeze({
    maxNodesPerRun: bounded(limits.maxNodesPerRun, LIMIT_FLOOR, PRODUCT_CEILING.maxNodesPerRun),
    maxParallelNodes: bounded(limits.maxParallelNodes, LIMIT_FLOOR, PRODUCT_CEILING.maxParallelNodes),
    maxNodesPerPhase: bounded(limits.maxNodesPerPhase, LIMIT_FLOOR, PRODUCT_CEILING.maxNodesPerPhase),
    maxDepth: bounded(limits.maxDepth, LIMIT_FLOOR, PRODUCT_CEILING.maxDepth),
    maxRevisionsPerNode: bounded(limits.maxRevisionsPerNode, OPTIONAL_FLOOR, PRODUCT_CEILING.maxRevisionsPerNode),
    maxReopens: bounded(limits.maxReopens, OPTIONAL_FLOOR, PRODUCT_CEILING.maxReopens),
    maxConclusionChars: bounded(limits.maxConclusionChars, LIMIT_FLOOR, PRODUCT_CEILING.maxConclusionChars),
  });
}
