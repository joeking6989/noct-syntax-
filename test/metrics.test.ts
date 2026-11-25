import { describe, expect, it } from 'vitest';
import { calculateMetrics } from '../src/metrics';
import { HIVE_DEFAULT_LIMITS } from '../src/limits';
import type { Phase, TaskNode, WorkflowProgram } from '../src/types';
import { validateProgram } from '../src/validate';

function node(id: string, ...dependsOn: string[]): TaskNode {
  return { id, instruction: id, dependsOn, requiredSkills: ['research'], tools: [], contextFrom: [], modelTier: 'fast', estimatedCost: 1 };
}

function phase(id: string, ...nodes: TaskNode[]): Phase {
  return { id, title: id, kind: 'GENERAL', nodes };
}

function program(...phases: Phase[]): WorkflowProgram {
  return { id: 'run', goal: 'Compare sources', topology: 'FANOUT', phases };
}

function attempt(phaseId: string, nodeId: string, workerId: string, cost: number, startOrder: number, finishOrder: number) {
  return { phaseId, nodeId, workerId, cost, startOrder, finishOrder };
}

function validate(workflow: WorkflowProgram) {
  return validateProgram(workflow, { limits: HIVE_DEFAULT_LIMITS, knownTools: new Set() });
}

describe('run metrics', () => {
  it('counts the slowest sibling at each level plus the serial recovery phase', () => {
    const workflow = program(phase('gather', node('c', 'a', 'b'), node('a'), node('b')), phase('recover', node('d', 'c')));
    const attempts = [
      attempt('gather', 'a', 'worker1', 4, 1, 3), attempt('gather', 'b', 'worker2', 6, 2, 4),
      attempt('gather', 'b', 'worker2', 5, 5, 6), attempt('gather', 'c', 'worker1', 2, 7, 8),
      attempt('recover', 'd', 'worker2', 9, 9, 10),
    ];
    expect(calculateMetrics(workflow, attempts, 1, 1, validate(workflow))).toEqual({
      phases: [
        { phaseId: 'gather', width: 2, peakConcurrency: 2, criticalPathSteps: 3, totalSteps: 4, spend: 17 },
        { phaseId: 'recover', width: 1, peakConcurrency: 1, criticalPathSteps: 1, totalSteps: 1, spend: 9 },
      ],
      criticalPathSteps: 4, totalSteps: 5, revisions: 1, reopens: 1, findings: [],
    });
  });

  it('counts only executed work and flags fan-out assigned to one worker', () => {
    const workflow = program(phase('p', node('a'), node('b'), node('c', 'a')));
    const attempts = [attempt('p', 'a', 'worker', 4, 1, 3), attempt('p', 'b', 'worker', 7, 4, 5)];
    expect(calculateMetrics(workflow, attempts, 0, 0, validate(workflow))).toEqual({
      phases: [{ phaseId: 'p', width: 2, peakConcurrency: 1, criticalPathSteps: 1, totalSteps: 2, spend: 11 }],
      criticalPathSteps: 1, totalSteps: 2, revisions: 0, reopens: 0,
      findings: [{ code: 'SERIAL_COLLAPSE', message: expect.any(String) }],
    });
  });

  it('accepts overlapping tasks on the same worker as parallel execution', () => {
    const workflow = program(phase('p', node('a'), node('b')));
    const attempts = [attempt('p', 'a', 'worker', 1, 1, 3), attempt('p', 'b', 'worker', 1, 2, 4)];
    const metrics = calculateMetrics(workflow, attempts, 0, 0, validate(workflow));
    expect(metrics.phases[0]?.peakConcurrency).toBe(2);
    expect(metrics.findings).toEqual([]);
  });

  it('detects independent tasks serialized across distinct workers', () => {
    const workflow = program(phase('p', node('a'), node('b')));
    const attempts = [attempt('p', 'a', 'one', 1, 1, 2), attempt('p', 'b', 'two', 1, 3, 4)];
    expect(calculateMetrics(workflow, attempts, 0, 0, validate(workflow)).findings)
      .toMatchObject([{ code: 'SERIAL_COLLAPSE' }]);
  });

  it('carries duplicate-task findings into the rejected receipt', () => {
    const workflow = program(phase('p', node('a'), { ...node('b'), instruction: ' A ' }));
    const metrics = calculateMetrics(workflow, [], 0, 0, validate(workflow));
    expect(metrics.findings).toMatchObject([{ code: 'FAKE_PARALLELISM', phaseId: 'p', nodeId: 'b' }]);
    expect(metrics.totalSteps).toBe(0);
  });
});
