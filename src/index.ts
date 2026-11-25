/** Noct Synaxis public API. */
export * from './types.js';
export type * from './ports.js';
export { DEFAULT_THRESHOLDS, routeTask } from './router.js';
export type { RouteDecision, RouterThresholds, TaskSignals } from './router.js';
export { HIVE_DEFAULT_LIMITS, PRODUCT_CEILING, clampLimits } from './limits.js';
export type { SynaxisLimits } from './limits.js';
export { validateProgram } from './validate.js';
export type {
  ValidationContext,
  ValidationErrorCode,
  ValidationIssue,
  ValidationResult,
  ValidationWarningCode,
} from './validate.js';
export { Matcher } from './matcher.js';
export type { MatchOutcome, MatcherOptions } from './matcher.js';
export { EvidenceBoard } from './board.js';
export type { BoardDependencies, BoardSnapshot, PostInput, PostOutcome, QuarantineRecord } from './board.js';
export { BudgetLedger } from './budget.js';
export type {
  BudgetDependencies,
  BudgetRefusalCode,
  BudgetSummary,
  CommitOutcome,
  OverrunRecord,
  PhaseBudget,
  RaiseRecord,
  ReserveOutcome,
} from './budget.js';
export { runProgram } from './runtime.js';
export type { PhaseMetrics, RunMetrics } from './metrics.js';
export type { AttemptReceipt, LearningRecord, NodeOutcome, NodeReasonCode, NodeStatus, RevisionRecord, RunInput, RunResult, RunStatus } from './runtime.js';
