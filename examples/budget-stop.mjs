// Shows a run stopping on its budget, with the reason code and a receipt for every attempt.
// Runs locally with stand-in workers: no model account, no network, no credentials.
//
// Five drafting tasks each estimate 30 cents. The run may spend 100 cents, and the
// host refuses every request to go over. Three tasks run. The fourth is refused
// before it starts, so its work is never paid for. The fifth task depends on it,
// so it is skipped. The run ends PAUSED, waiting on budget, instead of overspending.

import { DEFAULT_LIMITS, Matcher, runProgram } from '@noct-tech/synaxis';

const RUN_BUDGET_CENTS = 100;
const ESTIMATE_CENTS = 30;

const task = (id, instruction, dependsOn = []) => ({
  id, instruction, dependsOn, contextFrom: dependsOn,
  requiredSkills: ['draft'], tools: [], modelTier: 'fast', estimatedCost: ESTIMATE_CENTS,
});

const program = {
  id: 'client-report',
  goal: 'Draft a five-part client report without spending more than one dollar.',
  topology: 'PIPELINE',
  phases: [{
    id: 'drafting', title: 'Draft the report', kind: 'GATHER', blind: false,
    nodes: [
      task('summary', 'Draft the executive summary.'),
      task('findings', 'Draft the findings section.'),
      task('risks', 'Draft the risks section.'),
      task('plan', 'Draft the action plan.'),
      task('appendix', 'Draft the appendix from the action plan.', ['plan']),
    ],
  }],
};

const approvals = [];

const result = await runProgram({
  program,
  matcher: new Matcher([{ id: 'writer', skills: ['draft'], maxTier: 'fast', costWeight: 1, enabled: true }]),
  limits: { ...DEFAULT_LIMITS, maxParallelNodes: 1 },
  knownTools: new Set(),
  runBudget: RUN_BUDGET_CENTS,
  ports: {
    // Stand-in worker: reports the cost its model call would have had. Synaxis caps and
    // records only the costs its adapters report.
    worker: {
      execute: async ({ node }) => ({
        status: 'DONE',
        conclusion: `Draft of ${node.id}.`,
        evidence: [{ source: `local-demo/${node.id}`, claim: `Draft of ${node.id}.` }],
        cost: ESTIMATE_CENTS,
      }),
    },
    // The host's policy: never approve spending past the budget.
    approval: { request: async (req) => { approvals.push(req.reason); return 'DENIED'; } },
    control: { read: async () => 'CONTINUE' },
    screen: { screen: async () => ({ safe: true }) },
    trackRecords: { load: async () => [], save: async () => {} },
    trace: { emit() {} },
    now: Date.now,
  },
});

console.log(`Run status: ${result.status}`);
console.log(`Budget: ${RUN_BUDGET_CENTS} cents. Each task estimated: ${ESTIMATE_CENTS} cents.\n`);

console.log('Tasks:');
for (const o of result.nodes) {
  const why = o.code ? `  ${o.code}: ${o.reason}` : '';
  console.log(`  ${o.nodeId.padEnd(9)} ${o.status.padEnd(12)} cost ${String(o.cost).padStart(3)}${why}`);
}

console.log('\nReceipts (one per attempt that ran):');
for (const r of result.attempts) {
  console.log(`  ${r.nodeId.padEnd(9)} worker ${r.workerId}  attempt ${r.attempt}  ${r.status}  cost ${r.cost}  ${r.finishedAt - r.startedAt} ms`);
}

console.log(`\nOver-budget requests refused by the host: ${approvals.length}`);
console.log(`Total spent: ${result.budget.spent} cents of ${result.budget.runLimit}.`);

// The demo checks its own claims, so CI fails if the budget ever stops holding.
if (result.status !== 'PAUSED' || result.budget.spent > RUN_BUDGET_CENTS
  || result.nodes.find(n => n.nodeId === 'plan')?.code !== 'BUDGET_DENIED') {
  console.error('Budget demo did not behave as documented.');
  process.exit(1);
}
