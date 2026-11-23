import { runExample, task } from './demo-host.mjs';

await runExample({
  id: 'build-demo',
  goal: 'Build and verify a demo package manifest.',
  topology: 'PIPELINE',
  phases: [{
    id: 'build', title: 'Build and check', kind: 'BUILD',
    nodes: [task('assemble', 'Assemble the manifest.'), task('check', 'Check the generated manifest.', ['assemble'])],
  }],
}, async ({ node, context }) => {
  if (node.id === 'assemble') {
    return { status: 'DONE', conclusion: JSON.stringify({ name: 'demo', version: '1.0.0' }), evidence: [], cost: 0 };
  }
  const manifest = JSON.parse(context.assemble);
  const valid = manifest.name === 'demo' && manifest.version === '1.0.0';
  return {
    status: valid ? 'DONE' : 'FAILED',
    conclusion: valid ? 'Manifest name and version checked.' : 'Manifest failed validation.',
    evidence: [{ source: 'local-demo/manifest', claim: context.assemble }],
    cost: 0,
  };
});
