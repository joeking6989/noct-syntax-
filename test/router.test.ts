import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, routeTask, type TaskSignals } from '../src/index';

// Task sizes.
const ONE = 1;
const TWO = 2;
const THREE = 3;
const FOUR = 4;
const FIVE = 5;
const SIX = 6;
const SEVEN = 7;
const TEN = 10;
const SIXTEEN = 16;
const SEVENTEEN = 17;
const TWENTY = 20;
const FORTY = 40;
const NEGATIVE = -3;

// Shares between 0 and 1.
const LOW_SHARE = 0.2;
const LOW_INDEPENDENCE = 0.3;
const AT_MIN_INDEPENDENCE = 0.6;
const HIGH_INDEPENDENCE = 0.7;
const TOOL_HEAVY = 0.8;
const VERY_HIGH = 0.9;
const AT_SATURATION = 0.45;
const BELOW_SATURATION = 0.44;
const OUT_OF_RANGE = 5;

const independentWork: TaskSignals = {
  subtaskCount: SIX,
  independence: ONE,
  sequentialDepth: ONE,
  toolIntensity: LOW_SHARE,
  distinctSkills: false,
};

describe('Synaxis router', () => {
  it('keeps a task that does not split on a single agent', () => {
    const decision = routeTask({ ...independentWork, subtaskCount: ONE });
    expect(decision).toMatchObject({ topology: 'SINGLE', width: ONE });
    expect(decision.reasons[0]).toContain('does not split');
  });

  it('keeps step-by-step work on a single agent', () => {
    const decision = routeTask({ ...independentWork, subtaskCount: FIVE, independence: LOW_SHARE, sequentialDepth: FIVE });
    expect(decision).toMatchObject({ topology: 'SINGLE', width: ONE });
    expect(decision.reasons[0]).toContain('step-by-step');
  });

  it('hands step-by-step work on in order when the steps need different skills', () => {
    const decision = routeTask({ ...independentWork, subtaskCount: FOUR, independence: LOW_INDEPENDENCE, sequentialDepth: FOUR, distinctSkills: true });
    expect(decision).toMatchObject({ topology: 'PIPELINE', width: ONE });
    expect(decision.reasons).toHaveLength(TWO);
  });

  it('treats a long chain as step-by-step even when independence is claimed high', () => {
    expect(routeTask({ ...independentWork, subtaskCount: FOUR, independence: VERY_HIGH, sequentialDepth: THREE }).topology).toBe('SINGLE');
  });

  it('stays single when one agent is already good enough and the skills are the same', () => {
    const decision = routeTask({ ...independentWork, singleAgentBaseline: AT_SATURATION });
    expect(decision.topology).toBe('SINGLE');
    expect(decision.reasons[0]).toContain('45%');
  });

  it('still forms a team above the baseline when the parts need different skills', () => {
    expect(routeTask({ ...independentWork, singleAgentBaseline: VERY_HIGH, distinctSkills: true }).topology).toBe('FANOUT');
  });

  it('forms a team when the single-agent estimate is below the threshold', () => {
    expect(routeTask({ ...independentWork, singleAgentBaseline: BELOW_SATURATION }).topology).toBe('FANOUT');
  });

  it('fans out independent work at the width of its independent sub-problems', () => {
    expect(routeTask(independentWork)).toMatchObject({ topology: 'FANOUT', width: SIX });
    expect(routeTask({ ...independentWork, subtaskCount: TEN, independence: HIGH_INDEPENDENCE })).toMatchObject({ topology: 'FANOUT', width: SEVEN });
  });

  it('never fans out narrower than two', () => {
    expect(routeTask({ ...independentWork, subtaskCount: TWO, independence: AT_MIN_INDEPENDENCE })).toMatchObject({ topology: 'FANOUT', width: TWO });
  });

  it('switches to a swarm above sixteen parallel sub-problems', () => {
    expect(routeTask({ ...independentWork, subtaskCount: SIXTEEN })).toMatchObject({ topology: 'FANOUT', width: SIXTEEN });
    expect(routeTask({ ...independentWork, subtaskCount: SEVENTEEN })).toMatchObject({ topology: 'SWARM', width: SEVENTEEN });
  });

  it('halves the width of tool-heavy work and explains it', () => {
    const decision = routeTask({ ...independentWork, subtaskCount: FORTY, toolIntensity: TOOL_HEAVY });
    expect(decision).toMatchObject({ topology: 'SWARM', width: TWENTY });
    expect(decision.reasons[0]).toContain(`from ${FORTY} to ${TWENTY}`);
  });

  it('falls back to safe values for bad input', () => {
    expect(routeTask({ ...independentWork, subtaskCount: Number.NaN }).topology).toBe('SINGLE');
    expect(routeTask({ ...independentWork, subtaskCount: NEGATIVE }).topology).toBe('SINGLE');
    expect(routeTask({ ...independentWork, independence: Number.NaN }).topology).toBe('SINGLE');
    expect(routeTask({ ...independentWork, sequentialDepth: Number.POSITIVE_INFINITY }).topology).toBe('SINGLE');
    expect(routeTask({ ...independentWork, independence: OUT_OF_RANGE })).toMatchObject({ topology: 'FANOUT', width: SIX });
  });

  it('uses the host thresholds when given', () => {
    expect(routeTask(independentWork, { ...DEFAULT_THRESHOLDS, swarmAbove: FOUR }).topology).toBe('SWARM');
  });

  it('ships frozen defaults', () => {
    expect(Object.isFrozen(DEFAULT_THRESHOLDS)).toBe(true);
  });
});
