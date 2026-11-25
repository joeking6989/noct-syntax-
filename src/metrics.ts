import type { WorkflowProgram } from './types.js';
import { phaseLevels, phaseWidth, type ValidationIssue, type ValidationResult } from './validate.js';

interface AttemptMeasurement {
  readonly phaseId: string;
  readonly nodeId: string;
  readonly workerId: string;
  readonly cost: number;
  readonly startOrder: number;
  readonly finishOrder: number;
}

export interface PhaseMetrics {
  readonly phaseId: string;
  /** Maximum number of planned nodes on one dependency level. */
  readonly width: number;
  /** Observed peak of overlapping worker attempts, independent of clock precision. */
  readonly peakConcurrency: number;
  /** One step per worker invocation, including failed attempts and retries. */
  readonly totalSteps: number;
  readonly criticalPathSteps: number;
  /** Actual charges, in the budget ledger's minor units. */
  readonly spend: number;
}

export interface RunMetrics {
  readonly phases: readonly PhaseMetrics[];
  readonly totalSteps: number;
  readonly criticalPathSteps: number;
  readonly revisions: number;
  readonly reopens: number;
  readonly findings: readonly ValidationIssue<'SERIAL_COLLAPSE' | 'FAKE_PARALLELISM'>[];
}

export function calculateMetrics(
  program: WorkflowProgram,
  attempts: readonly AttemptMeasurement[],
  revisions: number,
  reopens: number,
  validation: ValidationResult,
): RunMetrics {
  let serializedSiblings = false;
  const phases = program.phases.map(phase => {
    const levels = phaseLevels(phase);
    const started = attempts.filter(attempt => attempt.phaseId === phase.id);
    const steps = new Map<string, number>();
    let spend = 0;
    for (const attempt of started) {
      steps.set(attempt.nodeId, (steps.get(attempt.nodeId) ?? 0) + 1);
      spend += attempt.cost;
    }
    const events = started.flatMap(a => [
      { order: a.startOrder, delta: 1 }, { order: a.finishOrder, delta: -1 },
    ]).sort((left, right) => left.order - right.order);
    let active = 0;
    let peakConcurrency = 0;
    for (const event of events) {
      active += event.delta;
      peakConcurrency = Math.max(peakConcurrency, active);
    }
    const executedLevels = new Set<number>();
    const slowestAtLevel = new Map<number, number>();
    for (const [nodeId, level] of levels ?? []) {
      if (steps.has(nodeId)) {
        if (peakConcurrency === 1 && executedLevels.has(level)) serializedSiblings = true;
        executedLevels.add(level);
      }
      slowestAtLevel.set(level, Math.max(slowestAtLevel.get(level) ?? 0, steps.get(nodeId) ?? 0));
    }
    return Object.freeze({
      phaseId: phase.id,
      width: levels ? phaseWidth(levels) : 0,
      peakConcurrency,
      totalSteps: started.length,
      criticalPathSteps: [...slowestAtLevel.values()].reduce((sum, count) => sum + count, 0),
      spend,
    });
  });

  const findings: ValidationIssue<'SERIAL_COLLAPSE' | 'FAKE_PARALLELISM'>[] = [];
  for (const issue of validation.errors) {
    if (issue.code === 'DUPLICATE_TASK') findings.push({ ...issue, code: 'FAKE_PARALLELISM' });
  }
  if (program.topology === 'FANOUT' || program.topology === 'SWARM') {
    const ranSerially = phases.every(phase => phase.peakConcurrency <= 1);
    if (phases.length && phases.every(phase => phase.width === 1)) {
      findings.push({ code: 'SERIAL_COLLAPSE', message: 'Every planned phase has width one.' });
    } else if (
      ranSerially
      && new Set(attempts.map(a => a.nodeId)).size > 1
      && new Set(attempts.map(a => a.workerId)).size === 1
    ) {
      findings.push({ code: 'SERIAL_COLLAPSE', message: 'One worker handled every executed task.' });
    } else if (serializedSiblings && ranSerially) {
      findings.push({ code: 'SERIAL_COLLAPSE', message: 'Independent tasks ran serially throughout the run.' });
    }
  }

  return Object.freeze({
    phases: Object.freeze(phases),
    criticalPathSteps: phases.reduce((sum, phase) => sum + phase.criticalPathSteps, 0),
    totalSteps: attempts.length,
    revisions,
    reopens,
    findings: Object.freeze(findings.map(finding => Object.freeze(finding))),
  });
}
