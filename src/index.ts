/** Noct Synaxis public API. */
export * from './types';
export type * from './ports';
export { DEFAULT_THRESHOLDS, routeTask } from './router';
export type { RouteDecision, RouterThresholds, TaskSignals } from './router';
export { HIVE_DEFAULT_LIMITS, PRODUCT_CEILING, clampLimits } from './limits';
export type { SynaxisLimits } from './limits';
export { validateProgram } from './validate';
export type {
  ValidationContext,
  ValidationErrorCode,
  ValidationIssue,
  ValidationResult,
  ValidationWarningCode,
} from './validate';
export { Matcher } from './matcher';
export type { MatchOutcome, MatcherOptions } from './matcher';
export { EvidenceBoard } from './board';
export type { BoardDependencies, BoardSnapshot, PostInput, PostOutcome, QuarantineRecord } from './board';
export { BudgetLedger } from './budget';
export type {
  BudgetDependencies,
  BudgetRefusalCode,
  BudgetSummary,
  CommitOutcome,
  OverrunRecord,
  PhaseBudget,
  RaiseRecord,
  ReserveOutcome,
} from './budget';
export { runProgram } from './runtime';
export type { RunMetrics } from './metrics';
export type { AttemptReceipt, LearningRecord, NodeOutcome, NodeReasonCode, NodeStatus, RevisionRecord, RunInput, RunResult, RunStatus } from './runtime';
