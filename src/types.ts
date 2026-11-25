/**
 * Noct Synaxis: core types.
 *
 * Synaxis is provider-neutral. It never calls a model itself: planning, work,
 * checking, approval and screening are done through ports the host supplies.
 */

/** How the work is shaped. The router picks it from measurable task signals. */
export type Topology = 'SINGLE' | 'PIPELINE' | 'FANOUT' | 'SWARM';

/** What a phase is for. A GATHER phase can run blind (see Phase.blind). */
export type PhaseKind = 'GATHER' | 'BUILD' | 'VERIFY' | 'INTEGRATE' | 'GENERAL';

/** The capability tier a node needs. The host maps each tier to a real model. */
export type ModelTier = 'fast' | 'standard' | 'deep';

/**
 * One unit of work: (instruction, context, tools, model tier). It names the skills it
 * needs and never a worker; the matcher picks the worker when the node runs.
 */
export interface TaskNode {
  readonly id: string;
  readonly instruction: string;
  readonly requiredSkills: readonly string[];
  /** Node ids that must finish first. They must be in the same phase or an earlier one. */
  readonly dependsOn: readonly string[];
  /**
   * Node ids whose conclusions this node receives. Nothing else is passed in,
   * so every worker starts from an isolated context.
   */
  readonly contextFrom: readonly string[];
  readonly tools: readonly string[];
  readonly modelTier: ModelTier;
  /** Estimated spend in whole minor units of the host's currency (cents). Reserved before the node starts. */
  readonly estimatedCost: number;
  /** The host must approve this node before it runs. */
  readonly approvalRequired?: boolean;
}

export interface Phase {
  readonly id: string;
  readonly title: string;
  readonly kind: PhaseKind;
  readonly nodes: readonly TaskNode[];
  /**
   * The gathering gate. Nodes in a blind phase cannot read each other's board posts,
   * so one wrong early answer cannot spread across the team.
   */
  readonly blind?: boolean;
  /** Spend cap for this phase, in whole minor units. */
  readonly budgetLimit?: number;
}

/**
 * The orchestration program. The planner writes it, the validator checks it and the
 * runtime runs it; the lead does not steer one call at a time.
 */
export interface WorkflowProgram {
  readonly id: string;
  readonly goal: string;
  readonly topology: Topology;
  readonly phases: readonly Phase[];
}

export interface EvidenceItem {
  /** Where the claim came from: a URL, file path, tool result id or artifact ref. */
  readonly source: string;
  readonly claim: string;
}

/** A worker's request to change its own brief while it keeps working. */
export interface RevisionRequest {
  readonly reason: string;
  /** What should change, in plain words: more context, another tool, a narrower scope. */
  readonly proposedChange: string;
}

/** What a worker returns: a conclusion with evidence, never its full transcript. */
export interface WorkerReport {
  readonly status: 'DONE' | 'FAILED' | 'REVISE';
  readonly conclusion: string;
  readonly evidence: readonly EvidenceItem[];
  /** Actual spend in whole minor units. */
  readonly cost: number;
  readonly revision?: RevisionRequest;
  readonly error?: string;
}

export interface WorkerProfile {
  readonly id: string;
  readonly skills: readonly string[];
  /** When supplied, only these tool references can be assigned to this worker. */
  readonly toolRefs?: readonly string[];
  /** The highest model tier this worker can serve. */
  readonly maxTier: ModelTier;
  /** Relative cost per call, used to break ties between equally good workers. */
  readonly costWeight: number;
  readonly enabled: boolean;
}

export interface BoardPost {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly workerId: string;
  readonly conclusion: string;
  readonly evidence: readonly EvidenceItem[];
  /** Milliseconds since the epoch, from the host's clock. */
  readonly postedAt: number;
}

/** Everything a worker receives. The runtime builds it; nothing outside it leaks in. */
export interface Assignment {
  readonly runId: string;
  readonly phaseId: string;
  readonly node: TaskNode;
  readonly workerId: string;
  /** Conclusions of the nodes listed in node.contextFrom, keyed by node id. */
  readonly context: Readonly<Record<string, string>>;
  /** Board posts this node may read. Posts from its own phase are left out when the phase is blind. */
  readonly board: readonly BoardPost[];
  /** 1 for the first try, then +1 for each revision. */
  readonly attempt: number;
}

export interface IntegrationVerdict {
  readonly pass: boolean;
  readonly problems: readonly string[];
  /** On a failed check, reopen gathering instead of only rejecting the answer. */
  readonly reopen: boolean;
  readonly answer?: string;
}

export type ApprovalDecision = 'APPROVED' | 'DENIED';

export interface ApprovalRequest {
  readonly runId: string;
  readonly kind: 'NODE' | 'BUDGET_RAISE';
  readonly phaseId: string;
  readonly nodeId?: string;
  readonly reason: string;
  /** For BUDGET_RAISE: the extra amount asked for, in whole minor units. */
  readonly amount?: number;
}

export type ControlSignal = 'CONTINUE' | 'STOP';

export interface ScreenVerdict {
  readonly safe: boolean;
  readonly reason?: string;
}

/** A worker's track record on one skill. The matcher learns from these. */
export interface TrackRecord {
  readonly workerId: string;
  readonly skill: string;
  readonly trials: number;
  readonly successes: number;
}

export type TraceEventType =
  | 'run.routed'
  | 'run.planned'
  | 'run.validated'
  | 'run.rejected'
  | 'phase.started'
  | 'phase.finished'
  | 'node.matched'
  | 'node.unmatched'
  | 'node.started'
  | 'node.reported'
  | 'node.revised'
  | 'budget.reserved'
  | 'budget.committed'
  | 'budget.raise_requested'
  | 'approval.requested'
  | 'screen.quarantined'
  | 'integration.checked'
  | 'integration.reopened'
  | 'run.stopped'
  | 'run.finished';

/**
 * One trace event. Attribute names follow the OpenTelemetry GenAI conventions where one
 * exists (for example gen_ai.agent.id), so hosts can export traces unchanged.
 */
export interface TraceEvent {
  readonly type: TraceEventType;
  readonly runId: string;
  /** Milliseconds since the epoch, from the host's clock. */
  readonly at: number;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}
