/**
 * Noct Synaxis: the matcher. The plan names the skills a task needs; the matcher picks
 * the worker when the task runs, from each worker's track record. Planning never depends
 * on which workers exist, so workers can join or leave without changing the planner.
 *
 * Scoring is the UCB rule: a worker's success rate on the skill plus an exploration bonus
 * that shrinks the more it has been tried. Untried workers get tried; reliable workers win
 * over time. The design follows DeOrch (decoupled orchestration, arXiv 2610.07556).
 */
import type { ModelTier, TaskNode, TrackRecord, WorkerProfile } from './types.js';

export interface MatcherOptions {
  /** How strongly untried or rarely tried workers are favoured. 0 turns exploration off. */
  readonly explorationWeight?: number;
  /**
   * Pseudo-results every worker starts with on every skill, for example from probe tasks.
   * With no prior, a worker that has never tried a skill is tried before any other.
   */
  readonly prior?: { readonly trials: number; readonly successes: number };
}

export type MatchOutcome =
  | { readonly ok: true; readonly workerId: string; readonly score: number; readonly reason: string }
  | { readonly ok: false; readonly code: 'UNMATCHED'; readonly reason: string; readonly missingSkills: readonly string[] };

interface Tally {
  readonly trials: number;
  readonly successes: number;
}

const DEFAULT_EXPLORATION_WEIGHT = 1;
const NO_PRIOR: Tally = Object.freeze({ trials: 0, successes: 0 });
const EMPTY_TALLY: Tally = NO_PRIOR;
/** Model tiers from weakest to strongest; a tier's rank is its position here. */
const TIERS_IN_ORDER: readonly ModelTier[] = Object.freeze(['fast', 'standard', 'deep']);
const TIER_RANK = new Map<ModelTier, number>(TIERS_IN_ORDER.map((tier, rank) => [tier, rank]));
/** An unknown tier ranks below every real tier, so it can never satisfy a task. */
const UNKNOWN_TIER_RANK = -1;
function rankOf(tier: ModelTier): number {
  return TIER_RANK.get(tier) ?? UNKNOWN_TIER_RANK;
}
/** Scores closer than this count as equal, so the cost tie-break decides. */
const SCORE_EPSILON = 1e-9;
/** Added inside the logarithm so the bonus is defined before anyone has been tried. */
const LOG_OFFSET = 1;

/** Track records are keyed by worker and skill; the separator cannot appear in a real id. */
const KEY_SEPARATOR = '\u0000';
function keyOf(workerId: string, skill: string): string {
  return `${workerId}${KEY_SEPARATOR}${skill}`;
}

function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function validTally(tally: Tally): boolean {
  return isCount(tally.trials) && isCount(tally.successes) && tally.successes <= tally.trials;
}

function usefulSkills(skills: readonly string[]): string[] {
  return [...new Set(skills.map(skill => skill.trim()).filter(skill => skill.length > 0))];
}

export class Matcher {
  private readonly workers: ReadonlyMap<string, WorkerProfile>;
  private readonly tallies = new Map<string, Tally>();
  private readonly explorationWeight: number;
  private readonly prior: Tally;

  constructor(workers: readonly WorkerProfile[], records: readonly TrackRecord[] = [], options: MatcherOptions = {}) {
    this.workers = new Map(workers.map(worker => [worker.id, worker]));
    const weight = options.explorationWeight ?? DEFAULT_EXPLORATION_WEIGHT;
    this.explorationWeight = Number.isFinite(weight) && weight >= 0 ? weight : DEFAULT_EXPLORATION_WEIGHT;
    this.prior = options.prior && validTally(options.prior) ? options.prior : NO_PRIOR;
    this.importRecords(records);
  }

  /**
   * Load stored track records, replacing any held for the same worker and skill.
   * Returns how many were refused as invalid (negative, fractional, or more successes than trials).
   */
  importRecords(records: readonly TrackRecord[]): number {
    return records.reduce((refused, record) => {
      const skill = record.skill.trim();
      if (record.workerId.length === 0 || skill.length === 0 || !validTally(record)) return refused + 1;
      this.tallies.set(keyOf(record.workerId, skill), { trials: record.trials, successes: record.successes });
      return refused;
    }, 0);
  }

  /** Every track record held, sorted so exports are stable. */
  exportRecords(): TrackRecord[] {
    return [...this.tallies.entries()]
      .map(([key, tally]) => {
        const [workerId = '', skill = ''] = key.split(KEY_SEPARATOR);
        return { workerId, skill, trials: tally.trials, successes: tally.successes };
      })
      .sort((a, b) => a.workerId.localeCompare(b.workerId) || a.skill.localeCompare(b.skill));
  }

  /** Record one finished task. Returns false, and records nothing, for an unknown worker. */
  record(workerId: string, skills: readonly string[], success: boolean): boolean {
    if (!this.workers.has(workerId)) return false;
    usefulSkills(skills).forEach(skill => {
      const key = keyOf(workerId, skill);
      const tally = this.tallies.get(key) ?? EMPTY_TALLY;
      this.tallies.set(key, { trials: tally.trials + 1, successes: tally.successes + (success ? 1 : 0) });
    });
    return true;
  }

  /** Pick the worker for a task, with a plain-English reason. */
  match(node: Pick<TaskNode, 'requiredSkills' | 'modelTier'> & Partial<Pick<TaskNode, 'tools'>>): MatchOutcome {
    const skills = usefulSkills(node.requiredSkills);
    if (skills.length === 0) {
      return { ok: false, code: 'UNMATCHED', reason: 'The task names no skills.', missingSkills: [] };
    }
    const enabled = [...this.workers.values()].filter(worker => worker.enabled);
    const missingSkills = skills.filter(skill => !enabled.some(worker => worker.skills.includes(skill)));
    if (missingSkills.length > 0) {
      return { ok: false, code: 'UNMATCHED', reason: `No available worker has: ${missingSkills.join(', ')}.`, missingSkills };
    }
    const candidates = enabled.filter(worker =>
      skills.every(skill => worker.skills.includes(skill))
      && rankOf(node.modelTier) !== UNKNOWN_TIER_RANK
      && rankOf(worker.maxTier) >= rankOf(node.modelTier));
    if (candidates.length === 0) {
      return {
        ok: false,
        code: 'UNMATCHED',
        reason: `No single available worker has all of ${skills.join(', ')} at the ${node.modelTier} tier or above.`,
        missingSkills: [],
      };
    }

    const tools = node.tools ?? [];
    const withTools = candidates.filter(({ toolRefs }) =>
      toolRefs === undefined || tools.every(tool => toolRefs.includes(tool)));
    if (withTools.length === 0) {
      return { ok: false, code: 'UNMATCHED', reason: 'No matching worker is bound to all the requested tools.', missingSkills: [] };
    }
    const scored = withTools
      .map(worker => ({ worker, score: this.score(worker.id, skills, withTools) }))
      .sort((a, b) => {
        if (Math.abs(a.score - b.score) > SCORE_EPSILON) return b.score - a.score;
        return a.worker.costWeight - b.worker.costWeight || a.worker.id.localeCompare(b.worker.id);
      });
    const best = scored[0];
    if (!best) return { ok: false, code: 'UNMATCHED', reason: 'No worker could be scored.', missingSkills: [] };
    return { ok: true, workerId: best.worker.id, score: best.score, reason: this.reasonFor(best.worker.id, skills) };
  }

  /** Average UCB score across the task's skills. Untried with no prior = infinite, so it is tried. */
  private score(workerId: string, skills: readonly string[], candidates: readonly WorkerProfile[]): number {
    const perSkill = skills.map(skill => {
      const own = this.tallies.get(keyOf(workerId, skill)) ?? EMPTY_TALLY;
      const trials = own.trials + this.prior.trials;
      if (trials === 0) return Number.POSITIVE_INFINITY;
      const mean = (own.successes + this.prior.successes) / trials;
      const allTrials = candidates.reduce((sum, candidate) =>
        sum + (this.tallies.get(keyOf(candidate.id, skill)) ?? EMPTY_TALLY).trials + this.prior.trials, 0);
      return mean + this.explorationWeight * Math.sqrt(Math.log(allTrials + LOG_OFFSET) / trials);
    });
    return perSkill.reduce((sum, value) => sum + value, 0) / perSkill.length;
  }

  private reasonFor(workerId: string, skills: readonly string[]): string {
    const parts = skills.map(skill => {
      const tally = this.tallies.get(keyOf(workerId, skill)) ?? EMPTY_TALLY;
      return tally.trials === 0 ? `untried on ${skill}` : `${tally.successes}/${tally.trials} on ${skill}`;
    });
    return `Chose ${workerId}: ${parts.join(', ')}.`;
  }
}
