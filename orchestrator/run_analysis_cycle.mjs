import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFactCheckAgent, runResearchSubagent, runSynthesisAgent } from './lib/agent_runner.mjs';
import { validateFactCheckVerdict, validateResearchArtifact } from './lib/contracts.mjs';
import { appendJsonLine, appendText, ensureDir, isoDate, readJson, writeJson, writeText } from './lib/fs_utils.mjs';

function parseArgs(argv) {
  const options = {
    date: isoDate(),
    session: 'afternoon',
    agentMode: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--date') options.date = argv[++index];
    else if (value === '--session') options.session = argv[++index];
    else if (value === '--agent-mode') options.agentMode = argv[++index];
  }
  return options;
}

async function main() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = path.resolve(rootDir, '..');
  const options = parseArgs(process.argv.slice(2));
  const config = readJson(path.join(rootDir, 'config', 'defaults.json'));
  const agentMode = options.agentMode ?? config.system.managedAgentMode ?? config.defaultAgentMode;
  const agentRuntimeRoot = path.resolve(repoRoot, 'agent_runtime');
  const runRoot = path.join(rootDir, 'runs', options.date);
  const analysisDir = path.join(runRoot, 'analysis');
  const eventLogPath = path.join(runRoot, 'events.jsonl');
  ensureDir(analysisDir);

  appendJsonLine(eventLogPath, {
    timestamp: new Date().toISOString(),
    run_date: options.date,
    stage: 'analysis_session_started',
    session: options.session,
    agent_mode: agentMode,
  });

  const topics = config.system.analysisTopics?.[options.session] ?? config.researchTopics;
  const researchArtifacts = [];
  for (const topic of topics) {
    const artifact = validateResearchArtifact(await runResearchSubagent({
      topic,
      runDate: options.date,
      config,
      agentMode,
      agentRuntimeRoot,
    }));
    researchArtifacts.push(artifact);
  }

  const factCheckVerdicts = [];
  for (const artifact of researchArtifacts) {
    factCheckVerdicts.push(validateFactCheckVerdict(await runFactCheckAgent({
      artifact,
      agentMode,
      agentRuntimeRoot,
    })));
  }

  const synthesis = await runSynthesisAgent({
    session: options.session,
    runDate: options.date,
    researchArtifacts,
    factCheckVerdicts,
    agentMode,
    agentRuntimeRoot,
  });

  const sessionJsonPath = path.join(analysisDir, `${options.session}.json`);
  const sessionMdPath = path.join(analysisDir, `${options.session}.md`);
  writeJson(sessionJsonPath, {
    ...synthesis,
    topics,
    research_artifact_ids: researchArtifacts.map(item => item.artifact_id),
  });
  writeText(sessionMdPath, [
    `# ${options.session} Session Analysis - ${options.date}`,
    '',
    synthesis.summary,
    '',
    '## Key Points',
    ...synthesis.key_points.map(item => `- ${item}`),
    '',
    '## Watchlist',
    ...synthesis.watchlist.map(item => `- ${item}`),
    '',
    '## Risk Notes',
    ...synthesis.risk_notes.map(item => `- ${item}`),
    '',
    '## Recommended Actions',
    ...synthesis.recommended_actions.map(item => `- ${item}`),
    '',
  ].join('\n'));

  if (options.session === 'night') {
    appendText(path.join(rootDir, 'memory', 'strategy_memory.md'), [
      '',
      `### ${options.date} night handoff`,
      `- Summary: ${synthesis.summary}`,
      `- Key risk: ${(synthesis.risk_notes ?? ['No risk notes'])[0]}`,
      `- Next focus: ${(synthesis.recommended_actions ?? ['Continue monitoring'])[0]}`,
      '',
    ].join('\n'));
  }

  appendJsonLine(eventLogPath, {
    timestamp: new Date().toISOString(),
    run_date: options.date,
    stage: 'analysis_session_completed',
    session: options.session,
    output_path: sessionJsonPath,
  });

  console.log(JSON.stringify({
    run_date: options.date,
    session: options.session,
    agent_mode: agentMode,
    output_path: sessionJsonPath,
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
