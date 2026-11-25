/**
 * Noct Synaxis: the runtime. Runs a validated program: phases in order, the ready tasks
 * inside a phase side by side up to the parallel limit, each worker on an isolated
 * context. Every task start is guarded by Founder control, the matcher, approval and the
 * budget; every result is screened onto the board, costed and learned from.
 *
 * Workers can request revised briefs, and the verifier can reopen gathering.
 */
import { EvidenceBoard, type BoardSnapshot } from './board.js';
import { BudgetLedger, type BudgetSummary } from './budget.js';
import { clampLimits, type SynaxisLimits } from './limits.js';
import { calculateMetrics, type RunMetrics } from './metrics.js';
import { RunTrace } from './trace.js';
import type { Matcher } from './matcher.js';
import type { SynaxisPorts } from './ports.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Assignment,
  ControlSignal,
  IntegrationVerdict,
  Phase,
  RevisionRequest,
  TaskNode,
  TraceEvent,
  TraceEventType,
  WorkerReport,
  WorkflowProgram,
} from './types.js';
import { validateProgram, type ValidationResult } from './validate.js';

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
  | 'RUNTIME_ERROR'
  | 'REVISION_REQUESTED'
  | 'REVISION_LIMIT'
  | 'REVISION_REFUSED'
  | 'REVISION_INVALID'
  | 'QUARANTINED';

export interface NodeOutcome {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly status: NodeStatus;
  readonly workerId?: string;
  /** Last attempt started, or 1 for a task that never started. */
  readonly attempt: number;
  /** Total cost committed across the task's attempts, in whole minor units. */
  readonly cost: number;
  readonly code?: NodeReasonCode;
  readonly missingSkills?: readonly string[];
  readonly reason?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

/** What carries from one attempt of a task to the next: who ran it, when, and the total committed cost. */
type NodeExecution = Pick<NodeOutcome, 'workerId' | 'startedAt' | 'finishedAt' | 'attempt' | 'cost'>;

/** One finished attempt, for the matcher and later for Ecdysis/Aeonic lesson proposals. */
export interface LearningRecord {
  readonly nodeId: string;
  readonly workerId: string;
  readonly skills: readonly string[];
  readonly success: boolean;
}

export interface RevisionRecord {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly workerId: string;
  /** Attempt that requested the revision. */
  readonly attempt: number;
  /** Only screened requests are retained. */
  readonly request?: RevisionRequest;
  /** A refusal code, or ACCEPTED when the new brief passed validation. */
  readonly outcome: 'ACCEPTED' | RevisionFailure;
}

export type RunStatus = 'COMPLETED' | 'FAILED' | 'PAUSED' | 'STOPPED' | 'REJECTED';

/** One actual worker invocation, including failures charged at the estimate. */
export interface AttemptReceipt {
  readonly phaseId: string;
  readonly nodeId: string;
  readonly workerId: string;
  readonly instruction: string;
  readonly dependsOn: readonly string[];
  readonly attempt: number;
  readonly startOrder: number;
  readonly finishOrder: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly cost: number;
  readonly status: 'DONE' | 'FAILED' | 'REVISE';
}

export interface RunResult {
  readonly attempts: readonly AttemptReceipt[];
  readonly trace: readonly TraceEvent[];
  readonly metrics: RunMetrics;
  readonly runId: string;
  readonly status: RunStatus;
  /** The screened answer, when a configured verifier supplied one on a pass. */
  readonly answer?: string;
  readonly reasons: readonly string[];
  readonly validation: ValidationResult;
  readonly nodes: readonly NodeOutcome[];
  readonly board: BoardSnapshot;
  readonly budget: BudgetSummary;
  readonly learning: readonly LearningRecord[];
  readonly revisions: readonly RevisionRecord[];
  /** Screened verifier decisions in order, including failures recovered later in the run. */
  readonly integrationChecks: readonly Omit<IntegrationVerdict, 'answer'>[];
  /** Number of validated recovery phases added to this run. */
  readonly reopens: number;
  readonly startedAt: number;
  readonly finishedAt: number;
}

export interface RunInput {
  readonly program: WorkflowProgram;
  readonly ports: Pick<SynaxisPorts, 'worker' | 'approval' | 'control' | 'screen' | 'trackRecords' | 'trace' | 'now'>
    & {
      readonly planner?: Partial<Pick<SynaxisPorts['planner'], 'reviseNode' | 'reopen'>>;
      readonly verifier?: SynaxisPorts['verifier'];
    };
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

type AttemptOutcome = Omit<NodeOutcome, 'nodeId' | 'phaseId' | 'attempt' | 'cost'> & {
  readonly cost?: number;
  readonly revision?: { readonly workerId: string; readonly request: RevisionRequest | undefined };
};

type RevisionFailure = Extract<NodeReasonCode, `REVISION_${string}` | 'QUARANTINED'>;
type RevisionOutcome = { readonly node: TaskNode } | { readonly code: RevisionFailure; readonly reason: string };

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

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && [...value].every(item => typeof item === 'string');
}

function isIntegrationVerdict(value: unknown): value is IntegrationVerdict {
  if (typeof value !== 'object' || value === null) return false;
  const verdict = value as Partial<IntegrationVerdict>;
  return typeof verdict.pass === 'boolean'
    && typeof verdict.reopen === 'boolean'
    && isTextList(verdict.problems)
    && (verdict.answer === undefined || typeof verdict.answer === 'string');
}

/** Check planner output before passing its fields to the program validator. */
function isTaskNode(value: unknown): value is TaskNode {
  if (typeof value !== 'object' || value === null) return false;
  const node = value as Partial<TaskNode>;
  return typeof node.id === 'string'
    && typeof node.instruction === 'string'
    && isTextList(node.requiredSkills)
    && isTextList(node.dependsOn)
    && isTextList(node.contextFrom)
    && isTextList(node.tools)
    && typeof node.modelTier === 'string'
    && isMoney(node.estimatedCost)
    && (node.approvalRequired === undefined || typeof node.approvalRequired === 'boolean');
}

function copyTaskNode(node: TaskNode): TaskNode {
  return {
    id: node.id,
    instruction: node.instruction,
    requiredSkills: [...node.requiredSkills],
    dependsOn: [...node.dependsOn],
    contextFrom: [...node.contextFrom],
    tools: [...node.tools],
    modelTier: node.modelTier,
    estimatedCost: node.estimatedCost,
    ...(node.approvalRequired === undefined ? {} : { approvalRequired: node.approvalRequired }),
  };
}

function isGatherPhase(value: unknown): value is Phase {
  if (typeof value !== 'object' || value === null) return false;
  const phase = value as Partial<Phase>;
  return phase.kind === 'GATHER'
    && typeof phase.id === 'string'
    && typeof phase.title === 'string'
    && Array.isArray(phase.nodes)
    && [...phase.nodes].every(isTaskNode)
    && (phase.blind === undefined || typeof phase.blind === 'boolean')
    && (phase.budgetLimit === undefined || isMoney(phase.budgetLimit));
}

class Run {
  private readonly trace: RunTrace;
  private readonly attempts: AttemptReceipt[] = [];
  private sequence = 0;
  private readonly limits: SynaxisLimits;
  private readonly board: EvidenceBoard;
  private readonly budget: BudgetLedger;
  private readonly outcomes = new Map<string, NodeOutcome>();
  private readonly learning: LearningRecord[] = [];
  private readonly revisions: RevisionRecord[] = [];
  private readonly integrationChecks: Omit<IntegrationVerdict, 'answer'>[] = [];
  private readonly reasons: string[] = [];
  private program: WorkflowProgram;
  private answer: string | undefined;
  private reopens = 0;
  private stopped = false;
  private paused = false;
  private started = 0;

  constructor(private readonly input: RunInput) {
    this.limits = clampLimits(input.limits);
    const { ports, program } = input;
    this.program = program;
    this.trace = new RunTrace(ports.trace);
    this.board = new EvidenceBoard({ runId: program.id, screen: ports.screen, now: ports.now, maxConclusionChars: this.limits.maxConclusionChars, trace: this.trace });
    const phaseLimits = Object.fromEntries(program.phases.flatMap(phase => phase.budgetLimit === undefined ? [] : [[phase.id, phase.budgetLimit]]));
    this.budget = new BudgetLedger({ runId: program.id, runLimit: input.runBudget, phaseLimits, approval: ports.approval, now: ports.now, trace: this.trace });
  }

  async execute(): Promise<RunResult> {
    const { program, ports } = this.input;
    const startedAt = ports.now();
    const validation = this.validate(program);
    if (!validation.ok) {
      this.emit('run.rejected', { 'synaxis.errors': validation.errors.length });
      return this.result('REJECTED', validation, startedAt, validation.errors.map(issue => issue.message));
    }
    this.emit('run.validated', { 'synaxis.warnings': validation.warnings.length, 'synaxis.topology': program.topology });

    await this.executePhasesInOrder(program.phases);

    const status = await this.integrate();
    await this.saveTrackRecords();
    return this.result(status, validation, startedAt, this.reasons);
  }

  /** Phases run one after another; each waits for the one before it. */
  private async executePhasesInOrder(phases: readonly Phase[]): Promise<void> {
    const [phase, ...rest] = phases;
    if (!phase) return;
    await this.executePhase(phase);
    await this.executePhasesInOrder(rest);
  }

  private async executePhase(phase: Phase): Promise<void> {
    if (this.stopped || this.paused) {
      phase.nodes.forEach(node => this.settle(node, phase, { status: 'NOT_STARTED', ...this.haltReason() }));
      return;
    }
    this.emit('phase.started', { 'synaxis.phase.id': phase.id, 'synaxis.phase.nodes': phase.nodes.length });
    await this.runPhase(phase);
    this.emit('phase.finished', { 'synaxis.phase.id': phase.id });
  }

  private validate(program: WorkflowProgram): ValidationResult {
    // A SINGLE route still starts with one task. Its recovery adds serial one-task phases.
    const needsPipelineValidation = program.topology === 'SINGLE' && program.phases.length > this.input.program.phases.length;
    const validationProgram: WorkflowProgram = needsPipelineValidation ? { ...program, topology: 'PIPELINE' } : program;
    return validateProgram(validationProgram, { limits: this.limits, knownTools: this.input.knownTools, runBudget: this.input.runBudget, depth: this.input.depth ?? FIRST_ATTEMPT });
  }

  private async integrate(): Promise<RunStatus> {
    const { verifier } = this.input.ports;
    const status = this.finalStatus();
    if (!verifier || status !== 'COMPLETED') return status;
    return this.integrateWith(verifier);
  }

  /** Checks the answer; on a failed check, reopens gathering and checks again until the reopen limit. */
  private async integrateWith(verifier: SynaxisPorts['verifier']): Promise<RunStatus> {
    const board = this.board.snapshot().posts;
    const verdict = await this.checkIntegration(verifier, board);
    if (!verdict) return 'FAILED';
    if (verdict.pass) {
      this.answer = verdict.answer;
      return 'COMPLETED';
    }

    const phase = await this.reopen(verdict, board);
    if (!phase) {
      this.reasons.push(...verdict.problems);
      return 'FAILED';
    }
    await this.executePhase(phase);
    const status = this.finalStatus();
    if (status !== 'COMPLETED') {
      this.reasons.push(...verdict.problems);
      return status;
    }
    return this.integrateWith(verifier);
  }

  private async checkIntegration(
    verifier: SynaxisPorts['verifier'],
    board: BoardSnapshot['posts'],
  ): Promise<IntegrationVerdict | undefined> {
    let candidate: unknown;
    try {
      candidate = await verifier.integrate({ goal: this.program.goal, board });
    } catch {
      this.reasons.push('The verifier could not check the answer.');
      this.emit('integration.checked', { 'synaxis.integration.status': 'ERROR' });
      return undefined;
    }
    if (!isIntegrationVerdict(candidate)) {
      this.reasons.push('The verifier returned an invalid decision.');
      this.emit('integration.checked', { 'synaxis.integration.status': 'INVALID' });
      return undefined;
    }

    const { pass, reopen } = candidate;
    const problems = Object.freeze([...candidate.problems]);
    const answer = pass ? candidate.answer : undefined;
    const messages = answer === undefined ? problems : [...problems, answer];
    if (messages.length > 0 && !await this.screenMessage(messages.join('\n'), `${this.program.id}/integration/${this.reopens}`)) {
      this.reasons.push('The verifier response did not pass screening.');
      this.emit('integration.checked', { 'synaxis.integration.status': 'QUARANTINED' });
      return undefined;
    }
    this.integrationChecks.push(Object.freeze({ pass, reopen, problems }));
    this.emit('integration.checked', { 'synaxis.integration.status': pass ? 'PASSED' : 'FAILED', 'synaxis.integration.reopen': reopen });
    return { pass, reopen, problems, ...(answer === undefined ? {} : { answer }) };
  }

  private async reopen(verdict: IntegrationVerdict, board: BoardSnapshot['posts']): Promise<Phase | undefined> {
    if (!verdict.reopen) {
      this.reasons.push('Integration failed without a request to reopen gathering.');
      return undefined;
    }
    if (this.reopens >= this.limits.maxReopens) {
      this.reasons.push('The run reached its integration reopen limit.');
      return undefined;
    }
    const { planner } = this.input.ports;
    if (!planner?.reopen) {
      this.reasons.push('No planner is configured to reopen gathering.');
      return undefined;
    }

    let proposal: unknown;
    try {
      proposal = await planner.reopen({ program: this.program, problems: verdict.problems, board });
    } catch {
      this.reasons.push('The planner could not reopen gathering.');
      return undefined;
    }
    if (proposal === undefined) {
      this.reasons.push('The planner declined to reopen gathering.');
      return undefined;
    }
    if (!isGatherPhase(proposal)) {
      this.reasons.push('The planner returned an invalid recovery phase.');
      return undefined;
    }
    const phase: Phase = {
      id: proposal.id,
      title: proposal.title,
      kind: proposal.kind,
      nodes: proposal.nodes.map(copyTaskNode),
      ...(proposal.blind === undefined ? {} : { blind: proposal.blind }),
      ...(proposal.budgetLimit === undefined ? {} : { budgetLimit: proposal.budgetLimit }),
    };
    const program = { ...this.program, phases: [...this.program.phases, phase] };
    const validation = this.validate(program);
    if (!validation.ok) {
      this.reasons.push(...validation.errors.map(issue => issue.message));
      return undefined;
    }
    if (this.program.topology === 'SINGLE' && phase.nodes.length !== FIRST_ATTEMPT) {
      this.reasons.push('A single-agent recovery phase must contain one task.');
      return undefined;
    }
    if (this.started + phase.nodes.length > this.limits.maxNodesPerRun) {
      this.reasons.push('The recovery phase exceeds the remaining task starts.');
      return undefined;
    }
    const instructions = [phase.title, ...phase.nodes.map(node => node.instruction)].join('\n');
    if (!await this.screenMessage(instructions, `${this.program.id}/integration/${this.reopens}/gather`)) {
      this.reasons.push('The recovery phase did not pass screening.');
      return undefined;
    }

    if (phase.budgetLimit !== undefined) this.budget.registerPhaseLimit(phase.id, phase.budgetLimit);
    this.program = program;
    this.reopens += 1;
    this.emit('integration.reopened', { 'synaxis.phase.id': phase.id, 'synaxis.integration.reopens': this.reopens });
    return phase;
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
            try {
              await this.runNode(node, phase);
            } catch (error) {
              // An unexpected fault must settle the task and free its slot, or the phase never ends.
              this.settle(node, phase, { status: 'FAILED', code: 'RUNTIME_ERROR', reason: error instanceof Error ? error.message : String(error) });
            } finally {
              running -= 1;
              pump();
            }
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

  private runNode(node: TaskNode, phase: Phase): Promise<void> {
    return this.runNodeAttempt(node, phase, FIRST_ATTEMPT, { attempt: FIRST_ATTEMPT, cost: NO_COST });
  }

  /** Runs one attempt; an accepted revision runs the revised brief as the next attempt. */
  private async runNodeAttempt(node: TaskNode, phase: Phase, attempt: number, carried: NodeExecution): Promise<void> {
    const { revision, ...outcome } = await this.runAttempt(node, phase, attempt);
    const { workerId, startedAt } = outcome;
    const execution: NodeExecution = workerId !== undefined && startedAt !== undefined
      ? {
        ...carried,
        attempt,
        workerId,
        startedAt: carried.startedAt ?? startedAt,
        cost: carried.cost + (outcome.cost ?? NO_COST),
        ...(outcome.finishedAt === undefined ? {} : { finishedAt: outcome.finishedAt }),
      }
      : carried;
    // Asking for a better brief is neither a success nor a failure, so it leaves the track record alone.
    if (workerId !== undefined && startedAt !== undefined && !revision) {
      const success = outcome.status === 'DONE';
      this.input.matcher.record(workerId, node.requiredSkills, success);
      this.learning.push({ nodeId: node.id, workerId, skills: [...node.requiredSkills], success });
    }

    const receipt = { ...outcome, ...execution };
    if (!revision) return this.settle(node, phase, receipt);

    const revised = await this.revise(node, phase, revision.request, attempt);
    const decision = 'node' in revised ? 'ACCEPTED' : revised.code;
    this.revisions.push(Object.freeze({
      nodeId: node.id,
      phaseId: phase.id,
      workerId: revision.workerId,
      attempt,
      outcome: decision,
      ...(revised.request === undefined ? {} : { request: revised.request }),
    }));
    this.emit('node.revised', { 'synaxis.node.id': node.id, 'synaxis.phase.id': phase.id, 'synaxis.node.attempt': attempt, 'synaxis.revision.outcome': decision });
    if (!('node' in revised)) {
      return this.settle(node, phase, { ...receipt, status: 'FAILED', code: revised.code, reason: revised.reason });
    }
    return this.runNodeAttempt(revised.node, phase, attempt + FIRST_ATTEMPT, execution);
  }

  private async runAttempt(node: TaskNode, phase: Phase, attempt: number): Promise<AttemptOutcome> {
    const { ports, matcher } = this.input;
    if (this.stopped || this.paused) return { status: 'NOT_STARTED', ...this.haltReason() };

    const signal = await this.readControl();
    if (signal !== 'CONTINUE') {
      this.stopped = true;
      this.emit('run.stopped', { 'synaxis.node.id': node.id });
    }
    const blocked = this.startBlock();
    if (blocked) return blocked;

    const match = matcher.match(node);
    if (match.ok === false) {
      this.emit('node.unmatched', { 'synaxis.node.id': node.id, 'synaxis.reason': match.reason });
      return { status: 'FAILED', code: 'UNMATCHED', reason: match.reason, missingSkills: match.missingSkills };
    }
    const workerId = match.workerId;
    this.emit('node.matched', { 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.reason': match.reason });

    if (node.approvalRequired) {
      this.emit('approval.requested', { 'synaxis.node.id': node.id });
      const decision = await this.askApproval({ runId: this.program.id, kind: 'NODE', phaseId: phase.id, nodeId: node.id, reason: `Task "${node.id}" needs approval before it runs: ${node.instruction}` });
      if (decision !== APPROVED) return { status: 'DENIED', workerId, code: 'APPROVAL_DENIED', reason: 'The task was not approved.' };
    }

    const reservation = await this.budget.reserve(phase.id, node.estimatedCost, node.id);
    // `in` checks narrow the same way under the engine's strict settings and the Hive's looser ones.
    if (!('reservationId' in reservation)) {
      this.paused = true;
      this.reasons.push(reservation.reason);
      return { status: 'NOT_STARTED', workerId, code: 'BUDGET_DENIED', reason: reservation.reason };
    }
    // Another attempt may have used the last slot or halted the run while this one waited.
    const blockedAfterReserve = this.startBlock();
    if (blockedAfterReserve) {
      this.budget.release(reservation.reservationId);
      return blockedAfterReserve;
    }
    this.started += 1;

    const assignment: Assignment = {
      runId: this.program.id,
      phaseId: phase.id,
      node,
      workerId,
      context: Object.fromEntries(node.contextFrom.flatMap(id => {
        const conclusion = this.board.conclusionOf(id);
        return conclusion === undefined ? [] : [[id, conclusion]];
      })),
      board: this.board.readable(phase),
      attempt,
    };
    const startedAt = ports.now();
    const startOrder = ++this.sequence;
    // Record worker concurrency at the port boundary, before screening or publishing.
    let workerFinishedAt = startedAt;
    let finishOrder = startOrder;
    const finish = (outcome: AttemptOutcome): AttemptOutcome => {
      const finishedAt = ports.now();
      const reported = outcome.status === 'DONE' ? 'DONE' : 'FAILED';
      const status = outcome.revision ? 'REVISE' : reported;
      this.attempts.push(Object.freeze({
        phaseId: phase.id, nodeId: node.id, workerId, instruction: node.instruction,
        dependsOn: Object.freeze([...node.dependsOn]), attempt, startOrder, finishOrder,
        startedAt, finishedAt: workerFinishedAt, cost: outcome.cost ?? NO_COST, status,
      }));
      return { ...outcome, workerId, startedAt, finishedAt };
    };
    this.emit('node.started', { 'gen_ai.operation.name': 'invoke_agent', 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.phase.id': phase.id, 'synaxis.node.attempt': attempt });

    let report: unknown;
    try {
      try {
        report = await ports.worker.execute(assignment);
      } finally {
        workerFinishedAt = ports.now();
        finishOrder = ++this.sequence;
      }
    } catch (error) {
      this.budget.commit(reservation.reservationId, node.estimatedCost);
      return finish({ status: 'FAILED', cost: node.estimatedCost, code: 'WORKER_ERROR', reason: error instanceof Error ? error.message : String(error) });
    }
    if (!isReport(report)) {
      this.budget.commit(reservation.reservationId, node.estimatedCost);
      return finish({ status: 'FAILED', cost: node.estimatedCost, code: 'BAD_REPORT', reason: 'The worker returned a report Synaxis could not read; the estimate was charged.' });
    }

    this.budget.commit(reservation.reservationId, report.cost);
    this.emit('node.reported', { 'synaxis.node.id': node.id, 'gen_ai.agent.id': workerId, 'synaxis.node.attempt': attempt, 'synaxis.report.status': report.status, 'synaxis.cost.actual': report.cost });
    if (report.status === 'REVISE') {
      return finish({ status: 'FAILED', cost: report.cost, revision: { workerId, request: report.revision } });
    }
    if (report.status === 'FAILED') {
      return finish({ status: 'FAILED', cost: report.cost, code: 'WORKER_FAILED', reason: report.error ?? 'The worker reported a failure.' });
    }
    const posted = await this.board.post({ nodeId: node.id, phaseId: phase.id, workerId, conclusion: report.conclusion, evidence: report.evidence });
    if (!('post' in posted)) {
      return finish({ status: 'FAILED', cost: report.cost, code: 'QUARANTINED', reason: posted.reason });
    }
    return finish({ status: 'DONE', cost: report.cost });
  }

  private startBlock(): AttemptOutcome | undefined {
    if (this.stopped || this.paused) return { status: 'NOT_STARTED', ...this.haltReason() };
    if (this.started >= this.limits.maxNodesPerRun) {
      return { status: 'NOT_STARTED', code: 'AGENT_LIMIT', reason: `The run already started its limit of ${this.limits.maxNodesPerRun} tasks.` };
    }
    return undefined;
  }

  private async revise(
    node: TaskNode,
    phase: Phase,
    rawRequest: RevisionRequest | undefined,
    attempt: number,
  ): Promise<RevisionOutcome & { readonly request?: RevisionRequest }> {
    if (typeof rawRequest?.reason !== 'string' || typeof rawRequest.proposedChange !== 'string'
      || !rawRequest.reason.trim() || !rawRequest.proposedChange.trim()) {
      return { code: 'REVISION_INVALID', reason: 'The worker returned an incomplete revision request.' };
    }
    const request = Object.freeze({ reason: rawRequest.reason, proposedChange: rawRequest.proposedChange });
    const text = `${request.reason}\n${request.proposedChange}`;

    const source = `${this.program.id}/${phase.id}/${node.id}/revision/${attempt}`;
    if (!await this.screenMessage(text, source)) {
      return { code: 'QUARANTINED', reason: 'The revision request did not pass screening.' };
    }
    if (attempt > this.limits.maxRevisionsPerNode) {
      return { code: 'REVISION_LIMIT', reason: 'The task reached its revision limit.', request };
    }
    return { ...await this.replanNode(node, phase, request, source), request };
  }

  private async replanNode(node: TaskNode, phase: Phase, request: RevisionRequest, source: string): Promise<RevisionOutcome> {
    const { planner } = this.input.ports;
    if (!planner?.reviseNode) return { code: 'REVISION_REQUESTED', reason: request.reason };

    let proposal: TaskNode | undefined;
    try {
      proposal = await planner.reviseNode({ program: this.program, phaseId: phase.id, node, request });
    } catch {
      return { code: 'REVISION_REFUSED', reason: 'The planner could not revise the task.' };
    }
    if (proposal === undefined) return { code: 'REVISION_REFUSED', reason: 'The planner declined to revise the task.' };
    if (!isTaskNode(proposal) || proposal.id !== node.id || (node.approvalRequired && !proposal.approvalRequired)) {
      return { code: 'REVISION_INVALID', reason: 'The revised brief must be a valid task with the same ID and keep any required approval.' };
    }

    // A revision may ask for another tool or skill, but widening the task's reach needs human approval.
    const widened = proposal.tools.some(tool => !node.tools.includes(tool))
      || proposal.requiredSkills.some(skill => !node.requiredSkills.includes(skill));
    const revisedNode = copyTaskNode(widened ? { ...proposal, approvalRequired: true } : proposal);
    if (!await this.screenMessage(revisedNode.instruction, `${source}/brief`)) {
      return { code: 'QUARANTINED', reason: 'The revised brief did not pass screening.' };
    }

    // Use the latest program: another task may have revised its brief while screening ran.
    const proposedProgram = {
      ...this.program,
      phases: this.program.phases.map(current => current.id === phase.id
        ? { ...current, nodes: current.nodes.map(task => task.id === node.id ? revisedNode : task) }
        : current),
    };
    const validation = this.validate(proposedProgram);
    if (!validation.ok) {
      return { code: 'REVISION_INVALID', reason: validation.errors.map(issue => issue.message).join(' ') };
    }
    if (revisedNode.dependsOn.some(id => this.outcomes.get(id)?.status !== 'DONE')) {
      return { code: 'REVISION_INVALID', reason: 'The revised brief depends on a task that has not completed.' };
    }
    this.program = proposedProgram;
    return { node: revisedNode };
  }

  private async screenMessage(text: string, source: string): Promise<boolean> {
    try {
      return (await this.input.ports.screen.screen({ text, source }))?.safe === true;
    } catch {
      return false;
    }
  }

  private settle(
    node: TaskNode,
    phase: Phase,
    outcome: Omit<NodeOutcome, 'nodeId' | 'phaseId' | 'attempt' | 'cost'> & Partial<Pick<NodeOutcome, 'attempt' | 'cost'>>,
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
    const order = this.program.phases.flatMap(phase => phase.nodes.map(node => node.id));
    const finishedAt = this.input.ports.now();
    this.emit('run.finished', { 'synaxis.run.status': status });
    return Object.freeze({
      runId: this.input.program.id,
      metrics: calculateMetrics(this.program, this.attempts, this.revisions.length, this.reopens, validation),
      attempts: Object.freeze(this.attempts.sort((a, b) => a.startOrder - b.startOrder)),
      trace: this.trace.snapshot(),
      status,
      ...(this.answer === undefined ? {} : { answer: this.answer }),
      reasons: Object.freeze([...new Set(reasons)]),
      validation,
      nodes: Object.freeze(order.flatMap(id => {
        const outcome = this.outcomes.get(id);
        return outcome ? [outcome] : [];
      })),
      board: this.board.snapshot(),
      budget: this.budget.summary(),
      learning: Object.freeze(this.learning.map(record => Object.freeze({ ...record }))),
      revisions: Object.freeze([...this.revisions]),
      integrationChecks: Object.freeze([...this.integrationChecks]),
      reopens: this.reopens,
      startedAt,
      finishedAt,
    });
  }

  private emit(type: TraceEventType, attributes: Record<string, string | number | boolean>): void {
    try {
      this.trace.emit({ type, runId: this.input.program.id, at: this.input.ports.now(), attributes });
    } catch {
      // A broken trace sink never changes a run.
    }
  }
}

/** Validate and run a program. An invalid program is rejected before any worker is called. */
export function runProgram(input: RunInput): Promise<RunResult> {
  return new Run(input).execute();
}
