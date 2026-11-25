/**
 * Noct Synaxis: the budget ledger. Money is reserved before a task starts and the real
 * cost recorded after. Every phase and the whole run have caps. Going over a cap means
 * asking the host's approval port; anything other than a clear APPROVED is a refusal.
 *
 * All amounts are whole minor units (cents), so the arithmetic is exact.
 * Reservations are handled one at a time, so tasks running in parallel cannot both
 * slip under a cap that only one of them fits.
 */
import type { ApprovalPort, TraceSink } from './ports.js';
import type { ApprovalDecision, ApprovalRequest, TraceEventType } from './types.js';

export interface BudgetDependencies {
  readonly runId: string;
  /** The whole run's cap. An invalid value counts as 0, so every cost needs approval. */
  readonly runLimit: number;
  /** Caps per phase id. A phase without one is limited only by the run cap. */
  readonly phaseLimits?: Readonly<Record<string, number>>;
  readonly approval: ApprovalPort;
  readonly now: () => number;
  readonly trace?: TraceSink;
}

export type BudgetRefusalCode = 'BAD_AMOUNT' | 'BUDGET_DENIED' | 'UNKNOWN_RESERVATION';

export type ReserveOutcome =
  | { readonly ok: true; readonly reservationId: string; readonly raised: boolean }
  | { readonly ok: false; readonly code: BudgetRefusalCode; readonly reason: string };

export type CommitOutcome =
  | { readonly ok: true; readonly overrun: number }
  | { readonly ok: false; readonly code: BudgetRefusalCode; readonly reason: string };

export interface RaiseRecord {
  readonly phaseId: string;
  readonly nodeId?: string;
  /** Extra amount approved, in whole minor units. */
  readonly amount: number;
  readonly at: number;
}

export interface OverrunRecord {
  readonly phaseId: string;
  readonly nodeId?: string;
  readonly estimated: number;
  readonly actual: number;
}

export interface PhaseBudget {
  readonly phaseId: string;
  readonly limit?: number;
  readonly spent: number;
  readonly reserved: number;
}

export interface BudgetSummary {
  readonly runLimit: number;
  readonly spent: number;
  readonly reserved: number;
  readonly phases: readonly PhaseBudget[];
  readonly raises: readonly RaiseRecord[];
  readonly overruns: readonly OverrunRecord[];
}

interface Reservation {
  readonly phaseId: string;
  readonly nodeId?: string;
  readonly amount: number;
}

interface PhaseState {
  limit?: number;
  spent: number;
  reserved: number;
}

const NO_MONEY = 0;
const APPROVED = 'APPROVED';

/** True for whole, non-negative, finite amounts in minor units. */
function isMoney(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value) && value >= NO_MONEY;
}

export class BudgetLedger {
  private runLimit: number;
  private spent = NO_MONEY;
  private reserved = NO_MONEY;
  private readonly phases = new Map<string, PhaseState>();
  private readonly reservations = new Map<string, Reservation>();
  private readonly raises: RaiseRecord[] = [];
  private readonly overruns: OverrunRecord[] = [];
  private nextReservation = 1;
  /** Reservations run one after another: each waits for the one before it. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: BudgetDependencies) {
    this.runLimit = isMoney(deps.runLimit) ? deps.runLimit : NO_MONEY;
    Object.entries(deps.phaseLimits ?? {}).forEach(([phaseId, limit]) => {
      this.registerPhaseLimit(phaseId, limit);
    });
  }

  /** Set the cap for a new phase. Existing spend and reservations are never reset. */
  registerPhaseLimit(phaseId: string, limit: number): void {
    if (this.phases.has(phaseId)) return;
    this.phases.set(phaseId, { limit: isMoney(limit) ? limit : NO_MONEY, spent: NO_MONEY, reserved: NO_MONEY });
  }

  /** Reserve a task's estimate before it starts, asking to raise a cap if it would go over. */
  async reserve(phaseId: string, estimate: number, nodeId?: string): Promise<ReserveOutcome> {
    const previous = this.queue;
    let done: () => void = () => undefined;
    this.queue = new Promise<void>(resolve => { done = resolve; });
    try {
      await previous;
      return await this.reserveNow(phaseId, estimate, nodeId);
    } finally {
      done();
    }
  }

  /** Record what a task really cost and release its reservation. Overruns are recorded, never hidden. */
  commit(reservationId: string, actual: number): CommitOutcome {
    const reservation = this.reservations.get(reservationId);
    if (!reservation) return { ok: false, code: 'UNKNOWN_RESERVATION', reason: `No open reservation "${reservationId}".` };
    if (!isMoney(actual)) return { ok: false, code: 'BAD_AMOUNT', reason: `The actual cost (${actual}) must be a whole, non-negative amount.` };
    this.reservations.delete(reservationId);
    const phase = this.phase(reservation.phaseId);
    phase.reserved -= reservation.amount;
    phase.spent += actual;
    this.reserved -= reservation.amount;
    this.spent += actual;
    const overrun = Math.max(NO_MONEY, actual - reservation.amount);
    if (overrun > NO_MONEY) {
      this.overruns.push({ phaseId: reservation.phaseId, ...this.nodeField(reservation.nodeId), estimated: reservation.amount, actual });
    }
    this.emit('budget.committed', { 'synaxis.phase.id': reservation.phaseId, 'synaxis.reservation.id': reservationId, 'synaxis.cost.actual': actual, 'synaxis.cost.overrun': overrun });
    return { ok: true, overrun };
  }

  /** Give a reservation back when its task never ran. */
  release(reservationId: string): boolean {
    const reservation = this.reservations.get(reservationId);
    if (!reservation) return false;
    this.reservations.delete(reservationId);
    this.phase(reservation.phaseId).reserved -= reservation.amount;
    this.reserved -= reservation.amount;
    return true;
  }

  summary(): BudgetSummary {
    return Object.freeze({
      runLimit: this.runLimit,
      spent: this.spent,
      reserved: this.reserved,
      phases: Object.freeze([...this.phases.entries()].map(([phaseId, state]) => Object.freeze({
        phaseId,
        ...(state.limit === undefined ? {} : { limit: state.limit }),
        spent: state.spent,
        reserved: state.reserved,
      }))),
      raises: Object.freeze(this.raises.map(raise => Object.freeze({ ...raise }))),
      overruns: Object.freeze(this.overruns.map(overrun => Object.freeze({ ...overrun }))),
    });
  }

  private async reserveNow(phaseId: string, estimate: number, nodeId: string | undefined): Promise<ReserveOutcome> {
    if (!isMoney(estimate)) return { ok: false, code: 'BAD_AMOUNT', reason: `The estimate (${estimate}) must be a whole, non-negative amount.` };
    const phase = this.phase(phaseId);
    const phaseShort = phase.limit === undefined ? NO_MONEY : Math.max(NO_MONEY, phase.spent + phase.reserved + estimate - phase.limit);
    const runShort = Math.max(NO_MONEY, this.spent + this.reserved + estimate - this.runLimit);
    const shortfall = Math.max(phaseShort, runShort);

    if (shortfall > NO_MONEY) {
      const which = [phaseShort > NO_MONEY ? `the "${phaseId}" phase cap` : '', runShort > NO_MONEY ? 'the run budget' : ''].filter(Boolean).join(' and ');
      const reason = `${nodeId ? `Task "${nodeId}"` : 'A task'} needs ${estimate}; that is ${shortfall} over ${which}.`;
      this.emit('budget.raise_requested', { 'synaxis.phase.id': phaseId, 'synaxis.cost.shortfall': shortfall });
      const decision = await this.askApproval({ runId: this.deps.runId, kind: 'BUDGET_RAISE', phaseId, ...this.nodeField(nodeId), reason, amount: shortfall });
      if (decision !== APPROVED) return { ok: false, code: 'BUDGET_DENIED', reason: `Not approved: ${reason}` };
      if (phase.limit !== undefined) phase.limit += phaseShort;
      this.runLimit += runShort;
      this.raises.push({ phaseId, ...this.nodeField(nodeId), amount: shortfall, at: this.deps.now() });
    }

    const reservationId = `${this.deps.runId}/r${this.nextReservation}`;
    this.nextReservation += 1;
    this.reservations.set(reservationId, { phaseId, ...this.nodeField(nodeId), amount: estimate });
    phase.reserved += estimate;
    this.reserved += estimate;
    this.emit('budget.reserved', { 'synaxis.phase.id': phaseId, 'synaxis.reservation.id': reservationId, 'synaxis.cost.estimated': estimate });
    return { ok: true, reservationId, raised: shortfall > NO_MONEY };
  }

  /** Ask the approval port. A port that throws, rejects or answers oddly counts as a denial. */
  private async askApproval(request: ApprovalRequest): Promise<ApprovalDecision | undefined> {
    try {
      return await this.deps.approval.request(request);
    } catch {
      return undefined;
    }
  }

  private phase(phaseId: string): PhaseState {
    const existing = this.phases.get(phaseId);
    if (existing) return existing;
    const created: PhaseState = { spent: NO_MONEY, reserved: NO_MONEY };
    this.phases.set(phaseId, created);
    return created;
  }

  /** Adds nodeId only when there is one (exact optional properties). */
  private nodeField(nodeId: string | undefined): { nodeId?: string } {
    return nodeId === undefined ? {} : { nodeId };
  }

  private emit(type: TraceEventType, attributes: Record<string, string | number>): void {
    try {
      this.deps.trace?.emit({ type, runId: this.deps.runId, at: this.deps.now(), attributes });
    } catch {
      // A broken trace sink never changes the money.
    }
  }
}
