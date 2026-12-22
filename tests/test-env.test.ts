import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_ENV_KEYS, withEnv, withoutEnv } from './helpers/test-env.ts';

test('withoutEnv removes provider keys and restores exact prior values', async () => {
  process.env.OPENAI_API_KEY = 'sk-prior-sentinel';
  try {
    delete process.env.TEXT_PROVIDER_API_KEY;
    const seen = await withoutEnv(PROVIDER_ENV_KEYS, () => ({
      openai: process.env.OPENAI_API_KEY,
      text: process.env.TEXT_PROVIDER_API_KEY,
    }));
    assert.equal(seen.openai, undefined);
    assert.equal(seen.text, undefined);
    assert.equal(process.env.OPENAI_API_KEY, 'sk-prior-sentinel');
    assert.equal(process.env.TEXT_PROVIDER_API_KEY, undefined);
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('withEnv sets dummy values and restores the environment even when fn throws', async () => {
  delete process.env.OPENAI_API_KEY;
  await assert.rejects(
    withEnv({ OPENAI_API_KEY: 'sk-dummy-control' }, () => {
      assert.equal(process.env.OPENAI_API_KEY, 'sk-dummy-control');
      throw new Error('fixture failure');
    }),
    /fixture failure/,
  );
  assert.equal(process.env.OPENAI_API_KEY, undefined);
});

test('negative control: a dummy provider key is visible without isolation', () => {
  // This is the exact condition that failed before the helper existed:
  // tests/ai-conversation-http.test.ts asserted 'not-configured' while the
  // machine-level environment carried a dummy key (reproduced 2026-12-21).
  return withEnv({ OPENAI_API_KEY: 'sk-dummy-control' }, () => {
    assert.equal(process.env.OPENAI_API_KEY, 'sk-dummy-control');
  }).then(() => {
    assert.equal(process.env.OPENAI_API_KEY, undefined);
  });
});
