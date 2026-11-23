/**
 * Noct Synaxis: the runtime. Runs a validated program: phases in order, the ready tasks
 * inside a phase side by side up to the parallel limit, each worker on an isolated
 * context. Every task start is guarded by Founder control, the matcher, approval and the
 * budget; every result is screened onto the board, costed and learned from.
 *
 * Revisions (CP07), the integration gate (CP08) and run metrics (CP09) build on this.
 */
import { EvidenceBoard, type BoardSnapshot } from './board';
import { BudgetLedger, type BudgetSummary } from './budget';
import { clampLimits, type SynaxisLimits } from './limits';
import type { Matcher } from './matcher';
import type { SynaxisPorts } from './ports';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Assignment,
  ControlSignal,
  Phase,
  TaskNode,
  TraceEventType,
  WorkerReport,
  WorkflowProgram,
} from './types';
import { validateProgram, type ValidationResult } from './validate';

export type NodeStatus = 'DONE' | 'FAILED' | 'SKIPPED' | 'DENIED' | 'NOT_STARTED';

export type NodeReasonCode =
  | 'UNMATCHED'
  | 'APPROVAL_DENIED'
  | 'BUDGET_DENIED'
  | 'RUN_STOPPED'
  | 'RUN_PAUSED'
  | 'AGENT_LIMIT'
  | 'DEPENDENCY_NOT_DONE'
  | 'WORKER_FAILED'
  | 'WORKER_ERROR'
  | 'BAD_REPORT'
  | 'REVISION_REQUESTED'
  | 'QUARANTINED';

export interface NodeOutcome {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly status: NodeStatus;
  readonly workerId?: string;
  readonly attempt: number;
  /** Real cost committed for this task, in whole minor units. */
  readonly cost: number;
  readonly code?: NodeReasonCode;
  readonly reason?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/** One finished task, for the matcher and later for Ecdysis/Aeonic lesson proposals. */
export interface LearningRecord {
  readonly nodeId: string;
  readonly workerId: string;
  readonly skills: readonly string[];
  readonly success: boolean;
}

export type RunStatus = 'COMPLETED' | 'FAILED' | 'PAUSED' | 'STOPPED' | 'REJECTED';

export interface RunResult {
  readonly runId: string;
  readonly status: RunStatus;
  readonly reasons: readonly string[];
  readonly validation: ValidationResult;
  readonly nodes: readonly NodeOutcome[];
  readonly board: BoardSnapshot;
  readonly budget: BudgetSummary;
  readonly learning: readonly LearningRecord[];
  readonly startedAt: number;
  readonly finishedAt: number;
}

export interface RunInput {
  readonly program: WorkflowProgram;
  readonly ports: Pick<SynaxisPorts, 'worker' | 'approval' | 'control' | 'screen' | 'trackRecords' | 'trace' | 'now'>;
  /** Holds the worker pool and track records. The runtime records every result into it. */
  readonly matcher: Matcher;
  readonly limits: SynaxisLimits;
  readonly knownTools: ReadonlySet<string>;
  /** The run's whole budget, in whole minor units. */
  readonly runBudget: number;
  /** Nesting depth: 1 for a top-level run, 2 for a lead's run over its specialists. */
  readonly depth?: number;
}

const FIRST_ATTEMPT = 1;
const NO_COST = 0;
const APPROVED: ApprovalDecision = 'APPROVED';
const TERMINAL: ReadonlySet<NodeStatus> = new Set<NodeStatus>(['DONE', 'FAILED', 'SKIPPED', 'DENIED', 'NOT_STARTED']);

function isMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= NO_COST;
}

function isReport(value: unknown): value is WorkerReport {
  if (typeof value !== 'object' || value === null) return false;
  const report = value as Partial<WorkerReport>;
  return (report.status === 'DONE' || report.status === 'FAILED' || report.status === 'REVISE')
    && typeof report.conclusion === 'string'
    && Array.isArray(report.evidence)
    && isMoney(report.cost);
}

class Run {
  private readonly limits: SynaxisLimits;
  private readonly board: EvidenceBoard;
  private readonly budget: BudgetLedger;
  private readonly outcomes = new Map<string, NodeOutcome>();
  private readonly learning: LearningRecord[] = [];
  private readonly reasons: string[] = [];
  private stopped = false;
  private paused = false;
  private started = 0;

  constructor(private readonly input: RunInput) {
    this.limits = clampLimits(input.limits);
    const { ports, program } = input;
    this.board = new EvidenceBoard({ runId: program.id, screen: ports.screen, now: ports.now, maxConclusionChars: this.limits.maxConclusionChars, trace: ports.trace });
    const phaseLimits = Object.fromEntries(program.phases.flatMap(phase => phase.budgetLimit === undefined ? [] : [[phase.id, phase.budgetLimit]]));
    this.budget = new BudgetLedger({ runId: program.id, runLimit: input.runBudget, phaseLimits, approval: ports.approval, now: ports.now, trace: ports.trace });
  }

  async execute(): Promise<RunResult> {
    const { program, ports } = this.input;
    const startedAt = ports.now();
    const validation = validateProgram(program, { limits: this.limits, knownTools: this.input.knownTools, runBudget: this.input.runBudget, depth: this.input.depth ?? FIRST_ATTEMPT });
    if (!validation.ok) {
      this.emit('run.rejected', { 'synaxis.errors': validation.errors.length });
      return this.result('REJECTED', validation, startedAt, validation.errors.map(issue => issue.message));
    }
    this.emit('run.validated', { 'synaxis.warnings': validation.warnings.length, 'synaxis.topology': program.topology });

    await program.phases.reduce(async (previous, phase) => {
      await previous;
      if (this.stopped || this.paused) {
        phase.nodes.forEach(node => this.settle(node, phase, { status: 'NOT_STARTED', ...this.haltReason() }));
        return;
      }
      this.emit('phase.started', { 'synaxis.phase.id': phase.id, 'synaxis.phase.nodes': phase.nodes.length });
      await this.runPhase(phase);
      this.emit('phase.finished', { 'synaxis.phase.id': phase.id });
    }, Promise.resolve());

    await this.saveTrackRecords();
    return this.result(this.finalStatus(), validation, startedAt, this.reasons);
  }

  /** Runs one phase: starts every ready task up to the parallel limit, refilling as tasks finish. */
  private runPhase(phase: Phase): Promise<void> {
    const waiting = new Map(phase.nodes.map(node => [node.id, node]));
    let running = 0;
    return new Promise<void>(resolve => {
      const pump = (): void => {
        // Tasks whose dependencies can no longer succeed are skipped.
        [...waiting.values()]
          .filter(node => node.dependsOn.some(id => this.isSettledBadly(id)))
          .forEach(node => {
            waiting.delete(node.id);
            const blocker = node.dependsOn.find(id => this.isSettledBadly(id)) ?? '';
            this.settle(node, phase, { status: 'SKIPPED', code: 'DEPENDENCY_NOT_DONE', reason: `"${blocker}" did not finish, so this task could not start.` });
          });
        if (this.stopped || this.paused) {
          [...waiting.values()].forEach(node => this.settle(node, phase, { status: 'NOT_STARTED', ...this.haltReason() }));
          waiting.clear();
        }
        const ready = [...waiting.values()].filter(node => node.dependsOn.every(id => this.outcomes.get(id)?.status === 'DONE'));
        ready.slice(0, Math.max(0, this.limits.maxParallelNodes - running)).forEach(node => {
          waiting.delete(node.id);
          running += 1;
          void (async () => {
            await this.runNode(node, phase);
            running -= 1;
            pump();
          })();
        });
        if (running === 0) {
          // Nothing running and nothing startable: anything left can never start.
          [...waiting.values()].forEach(node => this.settle(node, phase, { status: 'SKIPPED', code: 'DEPENDENCY_NOT_DONE', reason: 'Its dependencies never finished.' }));
          waiting.clear();
          resolve();
        }
      };
      pump();
    });
  }

  private async runNode(node: TaskNode, phase: Phase): Promise<void> {
    const { ports, matcher } = this.input;
    if (this.stopped || this.paused) return this.settle(node, phase, { status: 'NOT_STARTED', ...this.haltReason() });

    const signal = await this.readControl();
    if (signal !== 'CONTINUE') {
      this.stopped = true;
      this.emit('run.stopped', { 'synaxis.node.id': node.id });
      return this.settle(node, phase, { status: 'NOT_STARTED', ...this.haltReason() });
    }
    if (this.started >= this.limits.maxNodesPerRun) {
      return this.settle(node, phase, { status: 'NOT_STARTED', code: 'AGENT_LIMIT', reason: `The run already started its limit of ${this.limits.maxNodesPerRun} tasks.` });
    }

    const match = matcher.match(node);
    if (!match.ok) {
      this.emit('node.unmatched', { 'synaxis.node.id': node.id, 'synaxis.reason': match.reason });
      return this.settle(node, phase, { status: 'FAILED', code: 'UNMATCHED', reason: match.reason });
    }
    const workerId = match.workerId;
    this.emit('node.matched', { 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.reason': match.reason });

    if (node.approvalRequired) {
      this.emit('approval.requested', { 'synaxis.node.id': node.id });
      const decision = await this.askApproval({ runId: this.input.program.id, kind: 'NODE', phaseId: phase.id, nodeId: node.id, reason: `Task "${node.id}" needs approval before it runs: ${node.instruction}` });
      if (decision !== APPROVED) return this.settle(node, phase, { status: 'DENIED', workerId, code: 'APPROVAL_DENIED', reason: 'The task was not approved.' });
    }

    const reservation = await this.budget.reserve(phase.id, node.estimatedCost, node.id);
    // `in` checks narrow the same way under the engine's strict settings and the Hive's looser ones.
    if (!('reservationId' in reservation)) {
      this.paused = true;
      this.reasons.push(reservation.reason);
      return this.settle(node, phase, { status: 'NOT_STARTED', workerId, code: 'BUDGET_DENIED', reason: reservation.reason });
    }

    this.started += 1;
    const assignment: Assignment = {
      runId: this.input.program.id,
      phaseId: phase.id,
      node,
      workerId,
      context: Object.fromEntries(node.contextFrom.flatMap(id => {
        const conclusion = this.board.conclusionOf(id);
        return conclusion === undefined ? [] : [[id, conclusion]];
      })),
      board: this.board.readable(phase),
      attempt: FIRST_ATTEMPT,
    };
    const startedAt = ports.now();
    this.emit('node.started', { 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.phase.id': phase.id });

    let report: unknown;
    try {
      report = await ports.worker.execute(assignment);
    } catch (error) {
      this.budget.commit(reservation.reservationId, node.estimatedCost);
      return this.finish(node, phase, workerId, startedAt, node.estimatedCost, { status: 'FAILED', code: 'WORKER_ERROR', reason: error instanceof Error ? error.message : String(error) });
    }
    if (!isReport(report)) {
      this.budget.commit(reservation.reservationId, node.estimatedCost);
      return this.finish(node, phase, workerId, startedAt, node.estimatedCost, { status: 'FAILED', code: 'BAD_REPORT', reason: 'The worker returned a report Synaxis could not read; the estimate was charged.' });
    }

    this.budget.commit(reservation.reservationId, report.cost);
    this.emit('node.reported', { 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.report.status': report.status, 'synaxis.cost.actual': report.cost });
    if (report.status === 'REVISE') {
      return this.finish(node, phase, workerId, startedAt, report.cost, { status: 'FAILED', code: 'REVISION_REQUESTED', reason: report.revision?.reason ?? 'The worker asked for its brief to be changed.' });
    }
    if (report.status === 'FAILED') {
      return this.finish(node, phase, workerId, startedAt, report.cost, { status: 'FAILED', code: 'WORKER_FAILED', reason: report.error ?? 'The worker reported a failure.' });
    }
    const posted = await this.board.post({ nodeId: node.id, phaseId: phase.id, workerId, conclusion: report.conclusion, evidence: report.evidence });
    if (!('post' in posted)) {
      return this.finish(node, phase, workerId, startedAt, report.cost, { status: 'FAILED', code: 'QUARANTINED', reason: posted.reason });
    }
    return this.finish(node, phase, workerId, startedAt, report.cost, { status: 'DONE' });
  }

  /** Settle a task that ran, and record what it taught the matcher. */
  private finish(
    node: TaskNode,
    phase: Phase,
    workerId: string,
    startedAt: number,
    cost: number,
    outcome: { status: NodeStatus; code?: NodeReasonCode; reason?: string },
  ): void {
    const success = outcome.status === 'DONE';
    this.input.matcher.record(workerId, node.requiredSkills, success);
    this.learning.push({ nodeId: node.id, workerId, skills: [...node.requiredSkills], success });
    this.settle(node, phase, { ...outcome, workerId, cost, startedAt, finishedAt: this.input.ports.now() });
  }

  private settle(
    node: TaskNode,
    phase: Phase,
    outcome: { status: NodeStatus; workerId?: string; code?: NodeReasonCode; reason?: string; cost?: number; startedAt?: number; finishedAt?: number },
  ): void {
    if (this.outcomes.has(node.id)) return;
    this.outcomes.set(node.id, Object.freeze({ nodeId: node.id, phaseId: phase.id, attempt: FIRST_ATTEMPT, cost: NO_COST, ...outcome }));
  }

  /** The first rule that holds decides the run's status; a run with any unfinished task failed. */
  private finalStatus(): RunStatus {
    const rules: ReadonlyArray<readonly [boolean, RunStatus]> = [
      [this.stopped, 'STOPPED'],
      [this.paused, 'PAUSED'],
      [[...this.outcomes.values()].every(outcome => outcome.status === 'DONE'), 'COMPLETED'],
    ];
    return rules.find(([holds]) => holds)?.[1] ?? 'FAILED';
  }

  private isSettledBadly(nodeId: string): boolean {
    const outcome = this.outcomes.get(nodeId);
    return outcome !== undefined && TERMINAL.has(outcome.status) && outcome.status !== 'DONE';
  }

  private haltReason(): { code: NodeReasonCode; reason: string } {
    return this.stopped
      ? { code: 'RUN_STOPPED', reason: 'The run was stopped before this task started.' }
      : { code: 'RUN_PAUSED', reason: 'The run paused on its budget before this task started.' };
  }

  /** A control read that fails counts as STOP: the run halts with its finished work kept. */
  private async readControl(): Promise<ControlSignal> {
    try {
      const signal = await this.input.ports.control.read();
      if (signal === 'CONTINUE') return signal;
      this.reasons.push('Stopped by the control port.');
      return 'STOP';
    } catch (error) {
      this.reasons.push(`Stopped because the control state could not be read (${error instanceof Error ? error.message : String(error)}).`);
      return 'STOP';
    }
  }

  private async askApproval(request: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    try {
      return await this.input.ports.approval.request(request);
    } catch {
      return undefined;
    }
  }

  private async saveTrackRecords(): Promise<void> {
    try {
      await this.input.ports.trackRecords.save(this.input.matcher.exportRecords());
    } catch (error) {
      this.reasons.push(`Track records could not be saved (${error instanceof Error ? error.message : String(error)}); this run's learning is kept in the result.`);
    }
  }

  private result(status: RunStatus, validation: ValidationResult, startedAt: number, reasons: readonly string[]): RunResult {
    const order = this.input.program.phases.flatMap(phase => phase.nodes.map(node => node.id));
    const finishedAt = this.input.ports.now();
    this.emit('run.finished', { 'synaxis.run.status': status });
    return Object.freeze({
      runId: this.input.program.id,
      status,
      reasons: Object.freeze([...new Set(reasons)]),
      validation,
      nodes: Object.freeze(order.flatMap(id => {
        const outcome = this.outcomes.get(id);
        return outcome ? [outcome] : [];
      })),
      board: this.board.snapshot(),
      budget: this.budget.summary(),
      learning: Object.freeze(this.learning.map(record => Object.freeze({ ...record }))),
      startedAt,
      finishedAt,
    });
  }

  private emit(type: TraceEventType, attributes: Record<string, string | number | boolean>): void {
    try {
      this.input.ports.trace.emit({ type, runId: this.input.program.id, at: this.input.ports.now(), attributes });
    } catch {
      // A broken trace sink never changes a run.
    }
  }
}

/** Validate and run a program. An invalid program is rejected before any worker is called. */
export function runProgram(input: RunInput): Promise<RunResult> {
  return new Run(input).execute();
}
