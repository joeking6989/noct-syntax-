import { HIVE_DEFAULT_LIMITS, Matcher, runProgram } from '@noct-tech/synaxis';

export function task(id, instruction, dependsOn = []) {
  return {
    id, instruction, dependsOn, contextFrom: dependsOn,
    requiredSkills: ['demo'], tools: [], modelTier: 'fast', estimatedCost: 0,
  };
}

export async function runExample(program, execute) {
  const matcher = new Matcher(['demo-a', 'demo-b'].map(id => ({
    id, skills: ['demo'], maxTier: 'fast', costWeight: 1, enabled: true,
  })));

  const result = await runProgram({
    program, matcher, limits: HIVE_DEFAULT_LIMITS, knownTools: new Set(), runBudget: 0,
    ports: {
      worker: { execute },
      approval: { request: async () => 'DENIED' },
      control: { read: async () => 'CONTINUE' },
      // Demo stub for these local fixtures. A host supplies its own screening policy.
      screen: { screen: async () => ({ safe: true }) },
      trackRecords: { load: async () => [], save: async () => {} },
      trace: { emit() {} },
      now: Date.now,
    },
  });

  if (result.status !== 'COMPLETED') throw new Error(`Demo failed: ${result.status}`);
  console.log(JSON.stringify({
    status: result.status,
    findings: result.board.posts.map(({ nodeId, conclusion }) => ({ nodeId, conclusion })),
    metrics: result.metrics,
  }, null, 2));
}
