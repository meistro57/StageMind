import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Settings } from './config.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const indexPath = resolve(root, 'client/index.html');
const scriptPath = resolve(root, 'client/app.js');
// One explicitly-allowed binary asset. Not a static directory: the served
// surface stays exactly what is listed here.
const logoPath = resolve(root, 'client/logo.png');

export interface HttpDeps {
  settings: Settings;
  /** Creates a session; injected so tests can run without any API key. */
  createSession: (sdp: string) => Promise<{ id: string; sdp: string }>;
  hangupSession: (id: string) => Promise<void>;
}

function json(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('request_too_large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHandler({ settings, createSession, hangupSession }: HttpDeps) {
  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', settings.origin);

    // Exact-origin and exact-host checks: the bench is loopback-only.
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${settings.port}` && host !== `localhost:${settings.port}`) {
      json(res, 403, { error: 'Unexpected host.' });
      return;
    }
    if (req.method === 'POST' && req.headers.origin !== settings.origin) {
      json(res, 403, { error: 'Unexpected origin.' });
      return;
    }

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = await readFile(indexPath, 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/app.js') {
      const js = await readFile(scriptPath, 'utf8');
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(js);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/logo.png') {
      const png = await readFile(logoPath);
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'no-store' });
      res.end(png);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/config') {
      // Never returns the API key or any part of it.
      json(res, 200, {
        liveModel: settings.liveModel,
        maxSessionSeconds: settings.maxSessionSeconds,
        keyConfigured: Boolean(settings.apiKey),
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      if (!settings.apiKey) {
        json(res, 503, { error: 'Set OPENAI_API_KEY in .env, then restart the server.' });
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req, 64 * 1024));
      } catch {
        json(res, 400, { error: 'A JSON body with an SDP offer is required.' });
        return;
      }
      const sdp = (payload as { sdp?: unknown })?.sdp;
      if (typeof sdp !== 'string' || !sdp.startsWith('v=0') || sdp.length < 32) {
        json(res, 400, { error: 'A valid SDP offer is required.' });
        return;
      }
      try {
        const created = await createSession(sdp);
        json(res, 201, created);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 502;
        console.error('Live session creation failed with status', status);
        json(res, status, { error: 'Live session creation failed.' });
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions/close') {
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req, 4096));
      } catch {
        json(res, 400, { error: 'A session id is required.' });
        return;
      }
      const id = (payload as { id?: unknown })?.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        json(res, 400, { error: 'A session id is required.' });
        return;
      }
      try {
        await hangupSession(id);
        json(res, 200, { closed: true });
      } catch {
        json(res, 502, { closed: false });
      }
      return;
    }

    json(res, 404, { error: 'Not found.' });
  };
}
