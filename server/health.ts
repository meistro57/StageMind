// Health and update routes, as one chainable handler.
//
// Kept out of stage-http.ts and remote.ts so an update feature cannot change the
// behaviour of a stage command: this handler is consulted after both have
// declined the request, and it only ever handles /healthz and /api/update/*.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleUpdateRoute, readStatus, requestPending, type UpdateDeps } from './update-http.ts';

export interface HealthDeps extends UpdateDeps {
  /** Version this process is actually running, read from its own package.json. */
  version: string;
  isDirector: (req: IncomingMessage) => boolean;
}

export async function handleHealthAndUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HealthDeps,
): Promise<{ handled: boolean }> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

  // --- /healthz -------------------------------------------------------------
  //
  // Deliberately public and deliberately boring: the updater must be able to
  // ask "are you alive, and are you the version I installed?" without holding a
  // credential. It reveals the version, which the page footer already shows.
  if (url.pathname === '/healthz') {
    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'GET only.' }));
      return { handled: true };
    }
    const status = readStatus(deps.root);
    const body = JSON.stringify({
      ok: true,
      version: deps.version,
      // Enough for the updater to distinguish "idle" from "finishing a swap".
      updatePhase: status?.phase ?? 'idle',
      queued: requestPending(deps.root),
      uptimeSeconds: Math.floor(process.uptime()),
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
    return { handled: true };
  }

  if (url.pathname.startsWith('/api/update/')) {
    return handleUpdateRoute(req, res, { ...deps, root: deps.root });
  }

  return { handled: false };
}
