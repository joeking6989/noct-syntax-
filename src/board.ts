/**
 * Noct Synaxis: the evidence board. One shared board per run, instead of agents debating.
 * The largest design-space study of 2026 found persistent shared memory beat debate
 * (arXiv 2610.31709), and ArcticSwarm showed blind gathering stops one early mistake
 * from spreading (arXiv 2609.01870).
 *
 * Every post is screened before anyone can read it. A flagged post, or one the screen
 * could not check, is quarantined: kept for the receipt, never shown to another agent.
 */
import type { ScreenPort, TraceSink } from './ports.js';
import type { BoardPost, EvidenceItem, Phase, ScreenVerdict } from './types.js';

export interface BoardDependencies {
  readonly runId: string;
  readonly screen: ScreenPort;
  readonly now: () => number;
  /** Longest conclusion kept, in characters (SynaxisLimits.maxConclusionChars). */
  readonly maxConclusionChars: number;
  readonly trace?: TraceSink;
}

export interface PostInput {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly workerId: string;
  readonly conclusion: string;
  readonly evidence: readonly EvidenceItem[];
}

export interface QuarantineRecord {
  readonly nodeId: string;
  readonly phaseId: string;
  readonly workerId: string;
  readonly reason: string;
  readonly at: number;
}

export type PostOutcome =
  | { readonly accepted: true; readonly post: BoardPost; readonly clipped: boolean }
  | { readonly accepted: false; readonly reason: string };

export interface BoardSnapshot {
  readonly posts: readonly BoardPost[];
  readonly quarantined: readonly QuarantineRecord[];
}

/** Most evidence items kept per post. */
const MAX_EVIDENCE_ITEMS = 20;
/** Longest evidence source or claim kept, in characters. */
const MAX_EVIDENCE_FIELD_CHARS = 1_000;
const CLIP_MARKER = '…[clipped]';
const SCREEN_FAILED_REASON = 'The screen could not check this post, so it was held back.';

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - CLIP_MARKER.length);
  return `${text.slice(0, room)}${CLIP_MARKER}`.slice(0, max);
}

export class EvidenceBoard {
  /** Latest post per task: a revised task's new conclusion replaces its old one. */
  private readonly posts = new Map<string, BoardPost>();
  private readonly quarantine: QuarantineRecord[] = [];

  constructor(private readonly deps: BoardDependencies) {}

  /** Screen, clip and store a task's conclusion. Fails closed: an unchecked post is never shared. */
  async post(input: PostInput): Promise<PostOutcome> {
    if (input.nodeId.trim().length === 0 || input.phaseId.trim().length === 0) {
      return { accepted: false, reason: 'A post must name its task and phase.' };
    }
    const evidence = input.evidence.slice(0, MAX_EVIDENCE_ITEMS).map(item => ({
      source: clip(item.source, MAX_EVIDENCE_FIELD_CHARS),
      claim: clip(item.claim, MAX_EVIDENCE_FIELD_CHARS),
    }));
    const conclusion = clip(input.conclusion, Math.max(CLIP_MARKER.length, this.deps.maxConclusionChars));
    const clipped = conclusion !== input.conclusion
      || input.evidence.length > MAX_EVIDENCE_ITEMS
      || evidence.some((item, index) => item.source !== input.evidence[index]?.source || item.claim !== input.evidence[index]?.claim);

    const text = [conclusion, ...evidence.map(item => `${item.source}: ${item.claim}`)].join('\n');
    const verdict = await this.screen(text, `${this.deps.runId}/${input.phaseId}/${input.nodeId}`);
    // Only an explicit true counts as safe; anything else is held back.
    if (verdict?.safe !== true) {
      const reason = verdict?.reason ?? 'The screen flagged this post.';
      this.quarantine.push({ nodeId: input.nodeId, phaseId: input.phaseId, workerId: input.workerId, reason, at: this.deps.now() });
      this.emit('screen.quarantined', { 'synaxis.node.id': input.nodeId, 'synaxis.phase.id': input.phaseId, 'gen_ai.agent.id': input.workerId, 'synaxis.reason': reason });
      return { accepted: false, reason };
    }

    const post: BoardPost = Object.freeze({
      nodeId: input.nodeId,
      phaseId: input.phaseId,
      workerId: input.workerId,
      conclusion,
      evidence: Object.freeze(evidence.map(item => Object.freeze(item))),
      postedAt: this.deps.now(),
    });
    this.posts.set(input.nodeId, post);
    return { accepted: true, post, clipped };
  }

  /**
   * The posts a task in this phase may read. In a blind phase, posts from the same phase
   * are hidden, so searchers cannot copy each other; posts from other phases stay visible.
   */
  readable(phase: Pick<Phase, 'id' | 'blind'>): BoardPost[] {
    return [...this.posts.values()].filter(post => !(phase.blind && post.phaseId === phase.id));
  }

  /** The conclusion a task left, for routing it to the tasks that list it in contextFrom. */
  conclusionOf(nodeId: string): string | undefined {
    return this.posts.get(nodeId)?.conclusion;
  }

  /** Everything on the board, including what was held back, for the run's receipt. */
  snapshot(): BoardSnapshot {
    return Object.freeze({
      posts: Object.freeze([...this.posts.values()]),
      quarantined: Object.freeze(this.quarantine.map(record => Object.freeze({ ...record }))),
    });
  }

  /** Ask the screen. One that throws (before or after returning a promise) counts as unsafe. */
  private async screen(text: string, source: string): Promise<ScreenVerdict | undefined> {
    try {
      return await this.deps.screen.screen({ text, source });
    } catch {
      return { safe: false, reason: SCREEN_FAILED_REASON };
    }
  }

  private emit(type: 'screen.quarantined', attributes: Record<string, string>): void {
    try {
      this.deps.trace?.emit({ type, runId: this.deps.runId, at: this.deps.now(), attributes });
    } catch {
      // A broken trace sink never changes what the board does.
    }
  }
}
