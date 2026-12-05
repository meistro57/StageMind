import { createServer } from 'node:http';
import { settingsFromEnv } from './config.ts';
import { createGateway } from './openai.ts';
import { createHandler, createReaper } from './http.ts';

const settings = settingsFromEnv();
const gateway = createGateway(settings);

const reaper = settings.sessionReaper
  ? createReaper({
      maxSessionSeconds: settings.maxSessionSeconds,
      hangupSession: (id) => gateway.hangup(id),
      onReap: (id, outcome) => {
        // Log the id only as a prefix: a session id is not a secret, but the log
        // should not become a directory of live sessions either.
        const short = id.slice(0, 12);
        if (outcome === 'hung-up') console.log(`Reaper closed session ${short}… at ${settings.maxSessionSeconds}s.`);
        else console.error(`Reaper FAILED to close session ${short}… at ${settings.maxSessionSeconds}s; it may still bill.`);
      },
    })
  : undefined;

const server = createServer(
  createHandler({
    settings,
    createSession: async (sdp) => {
      const created = await gateway.create(sdp, {
        liveModel: settings.liveModel,
        delegation: 'client',
        ...(settings.idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds: settings.idleTimeoutSeconds }),
      });
      return { id: created.session.id, sdp: created.transport.sdp };
    },
    hangupSession: (id) => gateway.hangup(id),
    reaper,
  }),
);

server.listen(settings.port, '127.0.0.1', () => {
  console.log(
    [
      '',
      `StageMind voice bench -> ${settings.origin}`,
      `Loopback only · ${settings.maxSessionSeconds}s server-enforced session limit` +
        (settings.sessionReaper ? '' : ' (REAPER DISABLED)') +
        ` · idle timeout ${settings.idleTimeoutSeconds === undefined ? 'off' : `${settings.idleTimeoutSeconds}s`}` +
        ` · model ${settings.liveModel}`,
      settings.apiKey
        ? 'Server API key configured.'
        : 'Set OPENAI_API_KEY in .env and restart to connect. The UI will still load.',
      '',
    ].join('\n'),
  );
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n${signal} received; closing listener.`);
  // Drain live sessions BEFORE exiting. A restart is exactly when an open
  // session is most likely to be orphaned and left billing; the in-memory
  // reaper dies with the process, so it cannot protect us across a restart.
  if (reaper) {
    const armed = reaper.stopAll();
    if (armed.length > 0) {
      console.log(`Hanging up ${armed.length} live session(s) before exit.`);
      await Promise.allSettled(armed.map((id) => gateway.hangup(id)));
    }
  }
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 1000).unref();
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
