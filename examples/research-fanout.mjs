import { runExample, task } from './demo-host.mjs';

const sources = {
  hours: 'The demo library opens at 09:00 on weekdays.',
  access: 'The demo library has a step-free entrance on Station Road.',
};

await runExample({
  id: 'research-demo',
  goal: 'Summarize opening hours and accessibility from the example records.',
  topology: 'FANOUT',
  phases: [{
    id: 'research', title: 'Independent source checks', kind: 'GATHER', blind: true,
    nodes: [task('hours', 'Read the opening-hours record.'), task('access', 'Read the accessibility record.')],
  }],
}, async ({ node }) => ({
  status: 'DONE',
  conclusion: sources[node.id],
  evidence: [{ source: `local-demo/${node.id}`, claim: sources[node.id] }],
  cost: 0,
}));
