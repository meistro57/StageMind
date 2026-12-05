import { createServer } from 'node:http';
import { settingsFromEnv } from './config.ts';
import { createGateway } from './openai.ts';
import { createHandler } from './http.ts';

const settings = settingsFromEnv();
const gateway = createGateway(settings);

const server = createServer(
  createHandler({
    settings,
    createSession: async (sdp) => {
      const created = await gateway.create(sdp, {
        liveModel: settings.liveModel,
        delegation: 'client',
      });
      return { id: created.session.id, sdp: created.transport.sdp };
    },
    hangupSession: (id) => gateway.hangup(id),
  }),
);

server.listen(settings.port, '127.0.0.1', () => {
  console.log(
    [
      '',
      `StageMind voice bench -> ${settings.origin}`,
      `Loopback only · ${settings.maxSessionSeconds}s session guard · model ${settings.liveModel}`,
      settings.apiKey
        ? 'Server API key configured.'
        : 'Set OPENAI_API_KEY in .env and restart to connect. The UI will still load.',
      '',
    ].join('\n'),
  );
});

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n${signal} received; closing listener.`);
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 1000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
