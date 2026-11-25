import { describe, expect, it } from 'vitest';
import {
  BudgetLedger,
  type ApprovalDecision,
  type ApprovalPort,
  type ApprovalRequest,
  type BudgetDependencies,
  type TraceEvent,
} from '../src/index';

const NOW = 1_700_000_000_000;
const RUN_LIMIT = 1_000;
const PHASE_LIMIT = 300;
const CENTS_199 = 199;
const CENTS_101 = 101;
const CENTS_250 = 250;
const CENTS_400 = 400;
const CENTS_600 = 600;
const CENTS_900 = 900;
const ZERO = 0;
const NEGATIVE = -5;
const FRACTION = 10.5;
const ONE = 1;
const TWO = 2;

function approvals(answer: ApprovalDecision | 'THROW' | 'ODD'): { port: ApprovalPort; requests: ApprovalRequest[] } {
  const requests: ApprovalRequest[] = [];
  const port: ApprovalPort = {
    request: async request => {
      requests.push(request);
      if (answer === 'THROW') throw new Error('device offline');
      if (answer === 'ODD') return 'yes' as unknown as ApprovalDecision;
      return answer;
    },
  };
  return { port, requests };
}

function ledger(overrides: Partial<BudgetDependencies> = {}): BudgetLedger {
  return new BudgetLedger({
    runId: 'run-1',
    runLimit: RUN_LIMIT,
    phaseLimits: { gather: PHASE_LIMIT },
    approval: approvals('DENIED').port,
    now: () => NOW,
    ...overrides,
  });
}

async function reservationId(book: BudgetLedger, phaseId: string, amount: number, nodeId?: string): Promise<string> {
  const outcome = await book.reserve(phaseId, amount, nodeId);
  if ('reservationId' in outcome) return outcome.reservationId;
  throw new Error(outcome.reason);
}

describe('Synaxis budget ledger', () => {
  it('reserves before a task and records the real cost after, to the cent', async () => {
    const book = ledger();
    const first = await reservationId(book, 'gather', CENTS_199, 'a');
    const second = await reservationId(book, 'gather', CENTS_101, 'b');
    expect(book.summary()).toMatchObject({ spent: ZERO, reserved: CENTS_199 + CENTS_101 });
    expect(book.commit(first, CENTS_199)).toEqual({ ok: true, overrun: ZERO });
    expect(book.commit(second, CENTS_101 - ONE)).toEqual({ ok: true, overrun: ZERO });
    expect(book.summary()).toMatchObject({
      runLimit: RUN_LIMIT,
      spent: CENTS_199 + CENTS_101 - ONE,
      reserved: ZERO,
      phases: [{ phaseId: 'gather', limit: PHASE_LIMIT, spent: CENTS_199 + CENTS_101 - ONE, reserved: ZERO }],
    });
  });

  it('refuses to pass a phase cap without approval, and reserves nothing', async () => {
    const { port, requests } = approvals('DENIED');
    const book = ledger({ approval: port });
    await reservationId(book, 'gather', CENTS_250);
    const outcome = await book.reserve('gather', CENTS_101, 'b');
    expect(outcome).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
    expect(requests).toEqual([{ runId: 'run-1', kind: 'BUDGET_RAISE', phaseId: 'gather', nodeId: 'b', amount: CENTS_250 + CENTS_101 - PHASE_LIMIT, reason: expect.stringContaining('"gather" phase cap') }]);
    expect(book.summary()).toMatchObject({ reserved: CENTS_250, raises: [] });
  });

  it('refuses to pass the run budget without approval', async () => {
    const book = ledger();
    await reservationId(book, 'build', CENTS_900);
    const outcome = await book.reserve('build', CENTS_250);
    expect(outcome).toMatchObject({ ok: false, code: 'BUDGET_DENIED', reason: expect.stringContaining('run budget') });
  });

  it('raises only the caps that were short once approved, and records it', async () => {
    const { port, requests } = approvals('APPROVED');
    const book = ledger({ approval: port });
    await reservationId(book, 'gather', CENTS_250);
    const outcome = await book.reserve('gather', CENTS_101, 'b');
    expect(outcome).toMatchObject({ ok: true, raised: true });
    expect(requests).toHaveLength(ONE);
    const summary = book.summary();
    expect(summary.runLimit).toBe(RUN_LIMIT);
    expect(summary.phases[0]?.limit).toBe(CENTS_250 + CENTS_101);
    expect(summary.raises).toEqual([{ phaseId: 'gather', nodeId: 'b', amount: CENTS_250 + CENTS_101 - PHASE_LIMIT, at: NOW }]);
  });

  it('raises the run budget for a phase with no separate cap', async () => {
    const book = new BudgetLedger({
      runId: 'run-1', runLimit: ZERO, approval: approvals('APPROVED').port, now: () => NOW,
    });
    expect(await book.reserve('gather', ONE)).toMatchObject({ ok: true, raised: true });
    expect(book.summary()).toMatchObject({ runLimit: ONE, reserved: ONE });
    expect(book.summary().phases).toEqual([{ phaseId: 'gather', spent: ZERO, reserved: ONE }]);
  });

  it('keeps the existing cap and accounting if a phase is registered twice', async () => {
    const book = ledger();
    const spent = await reservationId(book, 'gather', CENTS_199);
    book.commit(spent, CENTS_199);
    await reservationId(book, 'gather', CENTS_101);
    book.registerPhaseLimit('gather', RUN_LIMIT);
    expect(book.summary().phases).toEqual([
      { phaseId: 'gather', limit: PHASE_LIMIT, spent: CENTS_199, reserved: CENTS_101 },
    ]);
    expect(await book.reserve('gather', ONE)).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
  });

  it('asks once for the larger shortfall when both caps are short', async () => {
    const { port, requests } = approvals('APPROVED');
    const book = ledger({ approval: port, runLimit: CENTS_600 });
    await reservationId(book, 'build', CENTS_250);
    await reservationId(book, 'gather', CENTS_250);
    expect(requests).toHaveLength(ZERO);
    expect(await book.reserve('gather', CENTS_101)).toMatchObject({ ok: true, raised: true });
    const phaseShort = CENTS_250 + CENTS_101 - PHASE_LIMIT;
    const runShort = CENTS_250 + CENTS_250 + CENTS_101 - CENTS_600;
    expect(requests).toHaveLength(ONE);
    expect(requests[0]?.amount).toBe(Math.max(phaseShort, runShort));
    expect(requests[0]?.reason).toContain('phase cap and the run budget');
    expect(book.summary().runLimit).toBe(CENTS_600 + runShort);
    expect(book.summary().phases.find(phase => phase.phaseId === 'gather')?.limit).toBe(PHASE_LIMIT + phaseShort);
  });

  it('treats an approval port that fails or answers oddly as a denial', async () => {
    const failing = ledger({ approval: approvals('THROW').port, runLimit: ZERO });
    const odd = ledger({ approval: approvals('ODD').port, runLimit: ZERO });
    const throwsNow = ledger({ approval: { request: () => { throw new Error('crash'); } }, runLimit: ZERO });
    expect(await failing.reserve('build', ONE)).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
    expect(await odd.reserve('build', ONE)).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
    expect(await throwsNow.reserve('build', ONE)).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
  });

  it('handles parallel reservations one at a time, so both cannot slip under a cap', async () => {
    const { port, requests } = approvals('DENIED');
    const book = ledger({ approval: port });
    const outcomes = await Promise.all([book.reserve('gather', CENTS_250), book.reserve('gather', CENTS_250)]);
    expect(outcomes.filter(outcome => outcome.ok)).toHaveLength(ONE);
    expect(requests).toHaveLength(ONE);
    expect(book.summary().reserved).toBe(CENTS_250);
  });

  it('gives reservations back when a task never runs', async () => {
    const book = ledger();
    const id = await reservationId(book, 'gather', CENTS_250);
    expect(book.release(id)).toBe(true);
    expect(book.release(id)).toBe(false);
    expect(book.summary().reserved).toBe(ZERO);
    expect(await book.reserve('gather', CENTS_250)).toMatchObject({ ok: true, raised: false });
  });

  it('records overruns instead of hiding them', async () => {
    const book = ledger();
    const id = await reservationId(book, 'build', CENTS_400, 'x');
    expect(book.commit(id, CENTS_600)).toEqual({ ok: true, overrun: CENTS_600 - CENTS_400 });
    expect(book.summary().overruns).toEqual([{ phaseId: 'build', nodeId: 'x', estimated: CENTS_400, actual: CENTS_600 }]);
  });

  it('refuses invalid amounts and unknown or repeated commits', async () => {
    const book = ledger();
    expect(await book.reserve('build', NEGATIVE)).toMatchObject({ ok: false, code: 'BAD_AMOUNT' });
    expect(await book.reserve('build', FRACTION)).toMatchObject({ ok: false, code: 'BAD_AMOUNT' });
    expect(await book.reserve('build', Number.NaN)).toMatchObject({ ok: false, code: 'BAD_AMOUNT' });
    const id = await reservationId(book, 'build', ONE);
    expect(book.commit(id, FRACTION)).toMatchObject({ ok: false, code: 'BAD_AMOUNT' });
    expect(book.commit(id, ONE)).toMatchObject({ ok: true });
    expect(book.commit(id, ONE)).toMatchObject({ ok: false, code: 'UNKNOWN_RESERVATION' });
    expect(book.commit('ghost', ONE)).toMatchObject({ ok: false, code: 'UNKNOWN_RESERVATION' });
  });

  it('treats broken caps as zero, so every cost needs approval', async () => {
    const book = ledger({ runLimit: Number.NaN, phaseLimits: { gather: NEGATIVE } });
    expect(book.summary().runLimit).toBe(ZERO);
    expect(await book.reserve('build', ZERO)).toMatchObject({ ok: true, raised: false });
    expect(await book.reserve('build', ONE)).toMatchObject({ ok: false, code: 'BUDGET_DENIED' });
    expect(book.summary().phases.find(phase => phase.phaseId === 'gather')?.limit).toBe(ZERO);
  });

  it('traces reservations, commits and raise requests, and survives a broken sink', async () => {
    const events: TraceEvent[] = [];
    const book = ledger({ trace: { emit: event => events.push(event) } });
    const id = await reservationId(book, 'gather', CENTS_250);
    book.commit(id, CENTS_250);
    await book.reserve('gather', CENTS_400);
    expect(events.map(event => event.type)).toEqual(['budget.reserved', 'budget.committed', 'budget.raise_requested']);
    const broken = ledger({ trace: { emit: () => { throw new Error('sink down'); } } });
    expect(await broken.reserve('gather', ONE)).toMatchObject({ ok: true });
  });

  it('numbers reservations per run and returns read-only summaries', async () => {
    const book = ledger();
    expect(await reservationId(book, 'a', ONE)).toBe('run-1/r1');
    expect(await reservationId(book, 'a', ONE)).toBe(`run-1/r${TWO}`);
    expect(Object.isFrozen(book.summary())).toBe(true);
    expect(Object.isFrozen(book.summary().phases)).toBe(true);
  });
});
