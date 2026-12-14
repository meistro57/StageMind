/**
 * Environment for updater lock tests that must never reach the network.
 *
 * The updater takes the lock before prepareCandidate(), where git would clone
 * the pinned GitHub repository and the candidate gate would run npm ci and the
 * full test suite on that clone. Rewriting the pinned URL to a nonexistent
 * local file URL makes any accidental fetch fail in milliseconds, so a lock
 * regression cannot turn the suite into a recursive live network run.
 */
export function offlineGitEnv(): Record<string, string> {
  const dead = 'file:///nonexistent/stagemind-offline-fixture.git';
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: 'true',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${dead}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/meistro57/StageMind.git',
    GIT_HTTP_LOW_SPEED_LIMIT: '1',
    GIT_HTTP_LOW_SPEED_TIME: '5',
    // If the candidate gate were ever reached, keep it trivial.
    npm_config_package_lock: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
}
