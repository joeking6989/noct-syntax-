import { describe, expect, it } from 'vitest';
import { Matcher, type ModelTier, type TaskNode, type TrackRecord, type WorkerProfile } from '../src/index';

const CHEAP = 1;
const DEAR = 3;
const ROUNDS = 20;
const NINE = 9;
const TEN = 10;
const FIVE = 5;
const TWO = 2;
const ONE = 1;
const ZERO = 0;
const NO_EXPLORATION = 0;
const FRACTION = 1.5;
const NEGATIVE = -1;

function worker(id: string, overrides: Partial<WorkerProfile> = {}): WorkerProfile {
  return { id, skills: ['research'], maxTier: 'deep', costWeight: CHEAP, enabled: true, ...overrides };
}

function task(requiredSkills: string[] = ['research'], modelTier: ModelTier = 'standard'): Pick<TaskNode, 'requiredSkills' | 'modelTier'> {
  return { requiredSkills, modelTier };
}

function record(workerId: string, trials: number, successes: number, skill = 'research'): TrackRecord {
  return { workerId, skill, trials, successes };
}

function chosen(matcher: Matcher, node = task()): string | undefined {
  const outcome = matcher.match(node);
  return outcome.ok ? outcome.workerId : undefined;
}

describe('Synaxis matcher', () => {
  it('reports the skills no available worker has', () => {
    const outcome = new Matcher([worker('a')]).match(task(['research', 'law']));
    expect(outcome).toMatchObject({ ok: false, code: 'UNMATCHED', missingSkills: ['law'] });
  });

  it('refuses when the skills are spread over workers but nobody has them all', () => {
    const outcome = new Matcher([worker('a'), worker('b', { skills: ['law'] })]).match(task(['research', 'law']));
    expect(outcome).toMatchObject({ ok: false, code: 'UNMATCHED', missingSkills: [] });
  });

  it('refuses workers below the model tier the task needs', () => {
    const outcome = new Matcher([worker('a', { maxTier: 'fast' })]).match(task(['research'], 'deep'));
    expect(outcome.ok).toBe(false);
    expect(chosen(new Matcher([worker('a', { maxTier: 'standard' })]), task(['research'], 'fast'))).toBe('a');
  });

  it('refuses a task with no skills or an unknown tier', () => {
    expect(new Matcher([worker('a')]).match(task([' '])).ok).toBe(false);
    expect(new Matcher([worker('a')]).match(task(['research'], 'huge' as ModelTier)).ok).toBe(false);
  });

  it('never picks a disabled worker', () => {
    const matcher = new Matcher([worker('a', { enabled: false }), worker('b')], [record('a', TEN, TEN), record('b', TEN, ZERO)]);
    expect(chosen(matcher)).toBe('b');
    expect(new Matcher([worker('a', { enabled: false })]).match(task())).toMatchObject({ ok: false, missingSkills: ['research'] });
  });

  it('tries an untried worker before relying on a proven one', () => {
    const matcher = new Matcher([worker('a'), worker('b')], [record('a', FIVE, FIVE)]);
    expect(chosen(matcher)).toBe('b');
  });

  it('learns to prefer the reliable worker from results', () => {
    const matcher = new Matcher([worker('good'), worker('bad')]);
    const picks = Array.from({ length: ROUNDS }, () => {
      const pick = chosen(matcher) ?? '';
      matcher.record(pick, ['research'], pick === 'good');
      return pick;
    });
    expect(picks.filter(pick => pick === 'good').length).toBeGreaterThan(picks.filter(pick => pick === 'bad').length);
    expect(picks.slice(-FIVE).every(pick => pick === 'good')).toBe(true);
  });

  it('breaks ties on cost, then on id', () => {
    expect(chosen(new Matcher([worker('dear', { costWeight: DEAR }), worker('cheap')]))).toBe('cheap');
    expect(chosen(new Matcher([worker('b'), worker('a')]))).toBe('a');
  });

  it('exploits only the record when exploration is off', () => {
    const matcher = new Matcher([worker('a'), worker('b')], [record('a', TEN, NINE), record('b', TWO, ONE)], { explorationWeight: NO_EXPLORATION });
    expect(chosen(matcher)).toBe('a');
  });

  it('uses a probe prior so untried workers are scored, not blindly tried', () => {
    const records = [record('a', TEN, TEN)];
    const prior = { trials: TWO, successes: ONE };
    expect(chosen(new Matcher([worker('a'), worker('b')], records, { prior, explorationWeight: NO_EXPLORATION }))).toBe('a');
    expect(chosen(new Matcher([worker('a'), worker('b')], records, { explorationWeight: NO_EXPLORATION }))).toBe('b');
  });

  it('scores multi-skill tasks across every skill', () => {
    const workers = [worker('a', { skills: ['research', 'law'] }), worker('b', { skills: ['research', 'law'] })];
    const records = [record('a', TEN, TEN), record('a', TEN, ZERO, 'law'), record('b', TEN, NINE), record('b', TEN, NINE, 'law')];
    expect(chosen(new Matcher(workers, records, { explorationWeight: NO_EXPLORATION }), task(['research', 'law']))).toBe('b');
  });

  it('explains every choice in plain words', () => {
    const matcher = new Matcher([worker('a')], [record('a', TEN, NINE)]);
    expect(matcher.match(task())).toMatchObject({ ok: true, reason: 'Chose a: 9/10 on research.' });
    expect(new Matcher([worker('a')]).match(task())).toMatchObject({ ok: true, reason: 'Chose a: untried on research.' });
  });

  it('records results only for known workers', () => {
    const matcher = new Matcher([worker('a')]);
    expect(matcher.record('ghost', ['research'], true)).toBe(false);
    expect(matcher.record('a', ['research', ' research ', ''], true)).toBe(true);
    expect(matcher.exportRecords()).toEqual([record('a', ONE, ONE)]);
  });

  it('keeps track records across export and import, refusing invalid ones', () => {
    const matcher = new Matcher([worker('a'), worker('b')], [record('b', TWO, ONE), record('a', TEN, NINE)]);
    expect(matcher.exportRecords()).toEqual([record('a', TEN, NINE), record('b', TWO, ONE)]);
    const restored = new Matcher([worker('a'), worker('b')]);
    const invalid = [record('a', ONE, TWO), record('a', NEGATIVE, ZERO), record('a', FRACTION, ONE), record('', ONE, ONE), record('a', ONE, ONE, ' ')];
    expect(restored.importRecords([...matcher.exportRecords(), ...invalid])).toBe(invalid.length);
    expect(restored.exportRecords()).toEqual(matcher.exportRecords());
  });

  it('falls back to safe options when given bad ones', () => {
    const matcher = new Matcher([worker('a')], [], { explorationWeight: Number.NaN, prior: { trials: ONE, successes: TWO } });
    expect(matcher.match(task())).toMatchObject({ ok: true, workerId: 'a', score: Number.POSITIVE_INFINITY });
  });
});
