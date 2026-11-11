import { randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';
import { runClaude } from './claude-run.mjs';

const RECONNECT_MIN = 1000;
const RECONNECT_MAX = 10000;
const MAX_TEXT = 4000;

/**
 * The bridge as a library (used by the command line and the desktop app).
 * `getToken` is called on every (re)connection: an expired token does not stop the bridge.
 * `onStatus`: 'connected' | 'disconnected' | 'error' (with detail).
 * `onTraffic({ dir: 'in'|'out'|'sys', type, runId?, detail?, ms?, error?, content? })`: one entry for every message
 * to/from the server. `content` (optional): prompt, final reply or error message, truncated to 4000 characters.
 * Streaming text counts as a single entry per run.
 * `maxRuns`: concurrent claude runs; above the limit the request gets an error.
 * If the server rejects the socket.io handshake the client does not retry by itself: here we retry with backoff and a fresh token.
 * If the connection drops, running runs are cancelled: nobody is waiting for the replies anymore.
 */
export function createBridge({ server, code, getToken, maxRuns = 4, log = () => {}, onStatus = () => {}, onRun = () => {}, onTraffic = () => {} }) {
  server = server.replace(/\/$/, '');
  const socket = io(`${server}/agent`, {
    auth: (cb) => getToken().then((token) => cb({ token, code }), (e) => { onStatus('error', e.message); cb({ token: '', code }); }),
    reconnectionDelay: RECONNECT_MIN,
    reconnectionDelayMax: RECONNECT_MAX,
  });
  let stopped = false;
  let delay = RECONNECT_MIN;
  let timer = null;
  // Handshake rejected (expired token, login down): socket.io never retries by itself (socket.active === false).
  const retryLater = () => {
    if (stopped || socket.active || timer) return;
    timer = setTimeout(() => { timer = null; socket.connect(); }, delay);
    delay = Math.min(delay * 2, RECONNECT_MAX);
  };
  const active = new Map(); // runId -> { cancel } (placeholder until claude has actually started)
  const cancelAll = () => { for (const r of active.values()) r.cancel(); };
  const startedAt = new Map(); // runId -> start time
  const textSeen = new Set();
  const truncate = (t) => { t = String(t ?? ''); return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}\n… troncato (${t.length} caratteri)` : t; };
  const traffic = (v) => { try { onTraffic({ ts: Date.now(), ...v }); } catch { /* the UI must not stop the bridge */ } };
  socket.on('connect', () => { delay = RECONNECT_MIN; log(`collegato a ${server}`); onStatus('connected'); traffic({ dir: 'sys', type: 'collegato' }); });
  socket.on('disconnect', (m) => { log(`scollegato (${m})`); cancelAll(); onStatus('disconnected', m); traffic({ dir: 'sys', type: 'scollegato', detail: m, error: m !== 'io client disconnect' }); });
  socket.on('connect_error', (e) => { log(`errore di connessione: ${e.message}`); onStatus('error', e.message); traffic({ dir: 'sys', type: 'errore connessione', detail: e.message, error: true }); retryLater(); });
  socket.on('run', async ({ runId, prompt, token, sessionId }) => {
    log(`run ${runId.slice(0, 8)} avviato`);
    startedAt.set(runId, Date.now());
    traffic({ dir: 'in', type: 'run', runId, detail: sessionId ? 'sessione ripresa' : 'nuova sessione', content: truncate(prompt) });
    const send = (event) => {
      if (socket.connected) socket.emit('event', { runId, event }); // while disconnected socket.io would queue stale events
      if (event.type === 'text') { if (textSeen.has(runId)) return; textSeen.add(runId); traffic({ dir: 'out', type: 'risposta in corso', runId }); return; }
      const ms = event.type === 'done' || event.type === 'error' ? Date.now() - (startedAt.get(runId) ?? Date.now()) : undefined;
      if (ms !== undefined) { startedAt.delete(runId); textSeen.delete(runId); }
      traffic({
        dir: 'out', runId, ms,
        content: event.type === 'done' ? truncate(event.reply) : event.type === 'error' ? truncate(event.message) : undefined,
        type: event.type === 'tool' ? `strumento ${event.name} ${event.phase === 'start' ? 'avvio' : 'fine'}` : event.type === 'done' ? 'risposta completa' : event.type,
        error: Boolean(event.isError) || event.type === 'error' || (event.type === 'done' && event.isError),
      });
    };
    if (active.size >= maxRuns) {
      send({ type: 'error', message: `Troppe richieste in corso su questo PC (massimo ${maxRuns}), riprova tra poco` });
      return;
    }
    // Placeholder right away (before any await): counts towards the limit and lets a cancel arrive while claude is starting.
    const entry = { cancelled: false, real: null, cancel() { this.cancelled = true; this.real?.cancel(); } };
    active.set(runId, entry);
    onRun(active.size);
    try {
      const run = await runClaude({
        prompt, token, sessionId, mcpUrl: `${server}/mcp`, onEvent: send,
        onClose: () => { active.delete(runId); onRun(active.size); log(`run ${runId.slice(0, 8)} chiuso`); },
      });
      entry.real = run;
      if (entry.cancelled) run.cancel();
    } catch (e) {
      active.delete(runId);
      onRun(active.size);
      send({ type: 'error', message: String(e.message ?? e) });
    }
  });
  socket.on('cancel', ({ runId }) => { traffic({ dir: 'in', type: 'cancel', runId }); active.get(runId)?.cancel(); });
  return { stop() { stopped = true; clearTimeout(timer); cancelAll(); socket.close(); } };
}

/**
 * Pairing code of this installation (8 characters, no 0/O/1/I). The server finds the bridge
 * by user + code, so several people sharing the same user do not swap chats.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newPairingCode() {
  const b = randomBytes(8);
  return [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
}
export const formatPairingCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;

/** Login with user and password: returns the JWT. */
export async function login(server, username, password) {
  let r;
  try {
    r = await fetch(`${server.replace(/\/$/, '')}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(10000),
    });
  } catch { throw new Error('Server non raggiungibile'); }
  if (r.status === 401) throw new Error('Utente o password errati');
  if (!r.ok) throw new Error(`Accesso fallito (${r.status})`);
  return (await r.json()).accessToken;
}
