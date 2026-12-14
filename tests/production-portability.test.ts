import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { visualMemoryDirFromEnv, visualMemoryEnabledFromEnv } from '../server/visual-memory.ts';
import { GPT_LIVE_WS_URL } from '../server/gpt-live-session.ts';

const REQUIRED_RUNTIME_FILES = [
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

test('production conversational operation has no workstation paths, Ollama, GPU or Hive hard dependency', async () => {
  for (const file of REQUIRED_RUNTIME_FILES) {
    const source = await readFile(resolve(file), 'utf8');
    assert.doesNotMatch(source, /\/home\/mark\//, `${file} must not embed a workstation absolute path`);
    assert.doesNotMatch(source, /localhost:11434|127\.0\.0\.1:11434/, `${file} must not hard-depend on a local Ollama endpoint`);
    assert.doesNotMatch(source, /\bCUDA\b|\bcuda\b|torch\.cuda/, `${file} must not require a workstation GPU runtime`);
  }
  const indexSource = await readFile(resolve('server/index.ts'), 'utf8');
  assert.doesNotMatch(indexSource, /from '\.\/ollama-provider\.ts'/, 'production server must not import the development Ollama provider');
  assert.doesNotMatch(indexSource, /from '\.\/ai-conversation\.ts'/, 'production server must not depend on Canvas Studio conversation providers');
  const directorSource = await readFile(resolve('client/director.js'), 'utf8');
  const stageSource = await readFile(resolve('client/stage.js'), 'utf8');
  assert.doesNotMatch(directorSource, /\bollama\b/i, 'production Director must not require local Ollama');
  assert.doesNotMatch(stageSource, /\bollama\b/i, 'audience stage must not require local Ollama');
  const conversationSource = await readFile(resolve('server/production-conversation.ts'), 'utf8');
  assert.doesNotMatch(conversationSource, /\bqdrant\b|\bhive\b/i, 'conversational canvas must not depend on external memory services');
  const gptSource = await readFile(resolve('server/gpt-live-session.ts'), 'utf8');
  assert.match(gptSource, /wss:\/\/api\.openai\.com\/v1\/live\/sessions/, 'GPT-Live uses the official provider websocket');
  assert.equal(GPT_LIVE_WS_URL, 'wss://api.openai.com/v1/live/sessions');
  assert.equal(visualMemoryDirFromEnv({}), '.stagemind/visual-memory', 'visual memory default is relative, not a workstation path');
  assert.equal(visualMemoryEnabledFromEnv({}), false, 'visual memory is opt-in and disabled by default');
});
