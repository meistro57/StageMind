import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { GPT_LIVE_WS_URL } from '../server/gpt-live-session.ts';
import { visualMemoryDirFromEnv, visualMemoryEnabledFromEnv } from '../server/visual-memory.ts';

const EVIDENCE_DIR = resolve('.stagemind/mission-014');
const files = [
  'server/index.ts',
  'server/production-conversation.ts',
  'server/production-conversation-http.ts',
  'server/production-canvas-memory.ts',
  'server/live-speech.ts',
  'server/gpt-live-session.ts',
  'server/visual-memory.ts',
  'server/show-tools.ts',
  'server/live-visual.ts',
  'server/live-canvas-http.ts',
  'client/director.js',
  'client/stage.js',
  'client/live-speech-player.js',
];

async function main(): Promise<void> {
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
  const add = (name: string, passed: boolean, detail: string) => checks.push({ name, passed, detail });
  for (const file of files) {
    const source = await readFile(resolve(file), 'utf8');
    add(`${file} no workstation absolute path`, !/\/home\/mark\//.test(source), '/home/mark/ not present');
    add(`${file} no local Ollama endpoint dependency`, !/localhost:11434|127\.0\.0\.1:11434/.test(source), 'no Ollama endpoint');
    add(`${file} no GPU runtime requirement`, !/\bCUDA\b|\bcuda\b|torch\.cuda/.test(source), 'no CUDA/GPU requirement');
  }
  const indexSource = await readFile(resolve('server/index.ts'), 'utf8');
  add('production server does not import development Ollama provider', !/from '\.\/ollama-provider\.ts'/.test(indexSource), 'no ollama-provider import');
  add('production server does not import Studio conversation providers', !/from '\.\/ai-conversation\.ts'/.test(indexSource), 'no ai-conversation import');
  const conversationSource = await readFile(resolve('server/production-conversation.ts'), 'utf8');
  add('conversational canvas has no Qdrant/Hive dependency', !/\bqdrant\b|\bhive\b/i.test(conversationSource), 'no qdrant/hive references');
  add('GPT-Live uses official provider WebSocket', GPT_LIVE_WS_URL === 'wss://api.openai.com/v1/live/sessions', GPT_LIVE_WS_URL);
  add('visual memory default relative and opt-in', visualMemoryDirFromEnv({}) === '.stagemind/visual-memory' && visualMemoryEnabledFromEnv({}) === false, 'VISUAL_MEMORY_ENABLED opt-in, relative default');
  const ok = checks.every((check) => check.passed);
  await mkdir(EVIDENCE_DIR, { recursive: true });
  const evidencePath = join(EVIDENCE_DIR, 'portability-evidence.json');
  await writeFile(evidencePath, `${JSON.stringify({
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    target: 'laptop with internet access, browser, microphone, projector and speakers',
    requiredRuntime: ['Node.js 24+', 'internet access to api.openai.com for GPT-Live', 'OPENAI_API_KEY server-side', 'browser (Director + stage) on loopback/LAN'],
    optionalServices: { ollama: 'not required by production server; Canvas Studio development only', qdrant: 'optional continuity recall; absent is fully supported', hiveMind: 'optional Eli context gateway; absent is fully supported', gpu: 'not required for production operation', visualMemory: 'opt-in local JSON files' },
    ok,
    checks,
    evidencePath,
  }, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok, checks: checks.length, failed: checks.filter((check) => !check.passed), evidencePath }, null, 2));
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
