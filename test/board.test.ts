import { describe, expect, it } from 'vitest';
import { EvidenceBoard, type BoardDependencies, type PostInput, type ScreenPort, type ScreenVerdict, type TraceEvent } from '../src/index';

const NOW = 1_700_000_000_000;
const MAX_CHARS = 40;
const LONG_TEXT_LENGTH = 100;
const FIELD_LIMIT = 1_000;
const TOO_MANY_EVIDENCE_ITEMS = 25;
const EVIDENCE_LIMIT = 20;
const ONE = 1;

const allowAll: ScreenPort = { screen: async () => ({ safe: true }) };

function board(overrides: Partial<BoardDependencies> = {}): EvidenceBoard {
  return new EvidenceBoard({ runId: 'run-1', screen: allowAll, now: () => NOW, maxConclusionChars: MAX_CHARS, ...overrides });
}

function input(nodeId: string, phaseId: string, overrides: Partial<PostInput> = {}): PostInput {
  return { nodeId, phaseId, workerId: `worker-${nodeId}`, conclusion: `Finding from ${nodeId}`, evidence: [{ source: 'https://example.org', claim: 'A fact' }], ...overrides };
}

function screenSaying(verdict: ScreenVerdict): ScreenPort {
  return { screen: async () => verdict };
}

describe('Synaxis evidence board', () => {
  it('shares accepted posts with a phase that is not blind', async () => {
    const shared = board();
    await shared.post(input('a', 'gather'));
    await shared.post(input('b', 'gather'));
    expect(shared.readable({ id: 'gather' }).map(post => post.nodeId)).toEqual(['a', 'b']);
  });

  it('hides a blind phase\'s own posts but shows earlier phases', async () => {
    const shared = board();
    await shared.post(input('early', 'scope'));
    await shared.post(input('a', 'gather'));
    expect(shared.readable({ id: 'gather', blind: true }).map(post => post.nodeId)).toEqual(['early']);
    expect(shared.readable({ id: 'write', blind: true }).map(post => post.nodeId)).toEqual(['early', 'a']);
  });

  it('quarantines a flagged post, never shows it, and logs it', async () => {
    const events: TraceEvent[] = [];
    const shared = board({ screen: screenSaying({ safe: false, reason: 'Prompt injection' }), trace: { emit: event => events.push(event) } });
    expect(await shared.post(input('a', 'gather'))).toEqual({ accepted: false, reason: 'Prompt injection' });
    expect(shared.readable({ id: 'other' })).toEqual([]);
    expect(shared.conclusionOf('a')).toBeUndefined();
    expect(shared.snapshot().quarantined).toEqual([{ nodeId: 'a', phaseId: 'gather', workerId: 'worker-a', reason: 'Prompt injection', at: NOW }]);
    expect(events).toEqual([{ type: 'screen.quarantined', runId: 'run-1', at: NOW, attributes: { 'synaxis.node.id': 'a', 'synaxis.phase.id': 'gather', 'gen_ai.agent.id': 'worker-a', 'synaxis.reason': 'Prompt injection' } }]);
  });

  it('holds a post back when the screen fails, however it fails', async () => {
    const rejecting = board({ screen: { screen: async () => { throw new Error('screen down'); } } });
    const throwing = board({ screen: { screen: () => { throw new Error('screen broken'); } } });
    const vague = board({ screen: { screen: async () => ({ safe: 'yes' } as unknown as ScreenVerdict) } });
    const empty = board({ screen: { screen: async () => undefined as unknown as ScreenVerdict } });
    const outcomes = await Promise.all([rejecting, throwing, vague, empty].map(shared => shared.post(input('a', 'gather'))));
    expect(outcomes.every(outcome => !outcome.accepted)).toBe(true);
    expect(outcomes[0]).toMatchObject({ reason: expect.stringContaining('could not check') });
    expect(outcomes[1]).toMatchObject({ reason: expect.stringContaining('could not check') });
    expect([rejecting, throwing, vague, empty].every(shared => shared.readable({ id: 'x' }).length === 0)).toBe(true);
  });

  it('screens the conclusion and every piece of evidence, with where it came from', async () => {
    const seen: { text: string; source: string }[] = [];
    const shared = board({ screen: { screen: async request => { seen.push(request); return { safe: true }; } } });
    await shared.post(input('a', 'gather', { conclusion: 'Supplier B is cheaper', evidence: [{ source: 'quote.pdf', claim: 'B costs less' }] }));
    expect(seen).toEqual([{ text: 'Supplier B is cheaper\nquote.pdf: B costs less', source: 'run-1/gather/a' }]);
  });

  it('clips long conclusions and evidence, and says so', async () => {
    const shared = board();
    const longText = 'x'.repeat(LONG_TEXT_LENGTH);
    const manyItems = Array.from({ length: TOO_MANY_EVIDENCE_ITEMS }, (_, index) => ({ source: `s${index}`, claim: 'c' }));
    const outcome = await shared.post(input('a', 'gather', { conclusion: longText, evidence: manyItems }));
    expect(outcome.accepted && outcome.clipped).toBe(true);
    const post = shared.readable({ id: 'x' })[0];
    expect(post?.conclusion).toHaveLength(MAX_CHARS);
    expect(post?.conclusion.endsWith('…[clipped]')).toBe(true);
    expect(post?.evidence).toHaveLength(EVIDENCE_LIMIT);

    const longClaim = await shared.post(input('b', 'gather', { evidence: [{ source: 's', claim: 'y'.repeat(FIELD_LIMIT + ONE) }] }));
    expect(longClaim.accepted && longClaim.clipped).toBe(true);
    expect(shared.readable({ id: 'x' })[1]?.evidence[0]?.claim).toHaveLength(FIELD_LIMIT);

    const short = await shared.post(input('c', 'gather'));
    expect(short.accepted && short.clipped).toBe(false);
  });

  it('keeps only the latest conclusion of a revised task', async () => {
    const shared = board();
    await shared.post(input('a', 'gather', { conclusion: 'First try' }));
    await shared.post(input('a', 'gather', { conclusion: 'After revision' }));
    expect(shared.conclusionOf('a')).toBe('After revision');
    expect(shared.readable({ id: 'x' })).toHaveLength(ONE);
  });

  it('refuses a post that does not name its task and phase', async () => {
    expect(await board().post(input(' ', 'gather'))).toMatchObject({ accepted: false });
    expect(await board().post(input('a', ''))).toMatchObject({ accepted: false });
  });

  it('keeps working when the trace sink breaks', async () => {
    const shared = board({ screen: screenSaying({ safe: false }), trace: { emit: () => { throw new Error('sink down'); } } });
    expect(await shared.post(input('a', 'gather'))).toEqual({ accepted: false, reason: 'The screen flagged this post.' });
  });

  it('hands out read-only posts and snapshots', async () => {
    const shared = board();
    await shared.post(input('a', 'gather'));
    const snapshot = shared.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.posts)).toBe(true);
    expect(Object.isFrozen(snapshot.posts[0])).toBe(true);
    expect(Object.isFrozen(snapshot.posts[0]?.evidence)).toBe(true);
  });
});
