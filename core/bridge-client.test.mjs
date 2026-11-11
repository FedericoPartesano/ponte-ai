import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { createBridge } from './bridge-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CODE = 'ABCD2345';

// `claude` finto in cima al PATH: cross-spawn lo trova come quello vero.
const fakeDir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
const binDir = join(fakeDir, 'bin');
mkdirSync(binDir);
symlinkSync(join(here, 'test-helpers', 'fake-claude.mjs'), join(binDir, 'claude'));
const originalPath = process.env.PATH;
process.env.PATH = `${binDir}${process.platform === 'win32' ? ';' : ':'}${originalPath}`;
process.env.FAKE_CLAUDE_DIR = fakeDir;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, what, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await cond();
    if (v) return v;
    await sleep(25);
  }
  assert.fail(`timeout in attesa di: ${what}`);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidOf = (prompt) => { const f = join(fakeDir, `pid-${prompt}`); return existsSync(f) ? Number(readFileSync(f, 'utf8')) : null; };
const calls = () => (existsSync(join(fakeDir, 'calls.log')) ? readFileSync(join(fakeDir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

/** Server socket.io finto sul namespace /agent; `accept(auth)` decide se il token e' valido. */
function startServer(port = 0, accept = (auth) => Boolean(auth.token)) {
  const http = createServer();
  const io = new Server(http);
  const state = { auths: [], sockets: [], events: [], io, http, port: 0 };
  io.of('/agent').use((socket, next) => {
    state.auths.push({ ...socket.handshake.auth });
    return accept(socket.handshake.auth) ? next() : next(new Error('unauthorized'));
  });
  io.of('/agent').on('connection', (socket) => {
    state.sockets.push(socket);
    socket.on('event', (e) => state.events.push(e));
  });
  // Rebinding a port right after closing it can briefly fail with EADDRINUSE: retry.
  const listen = (resolve, attempts = 20) => {
    http.once('error', (e) => { if (e.code === 'EADDRINUSE' && attempts > 0) setTimeout(() => listen(resolve, attempts - 1), 100); });
    http.listen(port, '127.0.0.1', () => { state.port = http.address().port; resolve(state); });
  };
  return new Promise((resolve) => listen(resolve));
}
const stopServer = (s) => new Promise((resolve) => { s.io.close(() => resolve()); });

describe('createBridge', () => {
  let server;
  let bridge;
  afterEach(async () => {
    for (const f of readdirSync(fakeDir)) if (f.startsWith('pid-')) rmSync(join(fakeDir, f)); // un test non deve vedere i pid del precedente
    bridge?.stop();
    bridge = undefined;
    if (server) await stopServer(server).catch(() => {});
    server = undefined;
  });
  after(() => { process.env.PATH = originalPath; rmSync(fakeDir, { recursive: true, force: true }); });

  const start = (opts = {}) => {
    const statuses = [];
    const p = createBridge({
      server: `http://127.0.0.1:${server.port}`, code: CODE,
      getToken: async () => 't1', onStatus: (s, d) => statuses.push([s, d]), ...opts,
    });
    return { p, statuses };
  };
  const connected = () => server.sockets.length > 0 && server.sockets.at(-1).connected;

  test('si connette inviando token e codice di abbinamento', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    assert.deepEqual(server.auths[0], { token: 't1', code: CODE });
  });

  test('richiama getToken a ogni riconnessione e invia il token nuovo', async () => {
    server = await startServer();
    let n = 0;
    ({ p: bridge } = start({ getToken: async () => `t${++n}` }));
    await waitFor(connected, 'prima connessione');
    server.sockets[0].conn.close(); // cade il trasporto: il client deve riconnettersi da solo
    await waitFor(() => server.auths.length >= 2, 'seconda autenticazione', 15000);
    assert.deepEqual(server.auths.map((a) => a.token), ['t1', 't2']);
  });

  test('getToken che fallisce segnala errore e poi si collega al tentativo successivo', async () => {
    server = await startServer();
    let n = 0;
    const { p, statuses } = start({ getToken: async () => { if (++n === 1) throw new Error('login giu'); return 'buono'; } });
    bridge = p;
    await waitFor(connected, 'connessione dopo il primo errore', 15000);
    assert.ok(statuses.some(([s, d]) => s === 'error' && d === 'login giu'), 'errore di login segnalato');
    assert.equal(statuses.at(-1)[0], 'connected');
    assert.equal(server.auths.at(-1).token, 'buono');
  });

  test('token respinto dal server: errore e nuovo tentativo con token nuovo', async () => {
    let n = 0;
    server = await startServer(0, (auth) => auth.token === 'valido');
    const { p, statuses } = start({ getToken: async () => (++n === 1 ? 'scaduto' : 'valido') });
    bridge = p;
    await waitFor(connected, 'connessione col token nuovo', 15000);
    assert.ok(statuses.some(([s]) => s === 'error'));
    assert.deepEqual(server.auths.map((a) => a.token), ['scaduto', 'valido']);
  });

  test('server che cade e torna su: il bridge si riconnette', async () => {
    server = await startServer();
    const port = server.port;
    const { p, statuses } = start();
    bridge = p;
    await waitFor(connected, 'prima connessione');
    await stopServer(server);
    await waitFor(() => statuses.some(([s]) => s === 'disconnected'), 'segnalazione di scollegamento');
    server = await startServer(port);
    await waitFor(connected, 'riconnessione al server tornato', 20000);
    assert.equal(statuses.at(-1)[0], 'connected');
  });

  test('run: avvia claude e rimanda testo e risposta finale', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-ok', prompt: 'ciao  a\ntutti', token: 'jwt' });
    await waitFor(() => server.events.some((e) => e.event.type === 'done'), 'evento done');
    const types = server.events.map((e) => e.event.type);
    assert.deepEqual(types, ['text', 'done']);
    const done = server.events.at(-1);
    assert.equal(done.runId, 'run-ok');
    assert.equal(done.event.reply, 'ciao');
    assert.equal(done.event.isError, false);
    assert.equal(calls().find((c) => c.prompt === 'ciao a tutti')?.resume, null, 'prompt normalizzato, nessun --resume');
  });

  test('cancel: uccide il processo claude e segnala errore', async () => {
    server = await startServer();
    let inUso = 0;
    ({ p: bridge } = start({ onRun: (n) => { inUso = n; } }));
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-hang', prompt: 'hang', token: 'jwt' });
    const pid = await waitFor(() => pidOf('hang'), 'avvio del processo');
    assert.ok(alive(pid));
    server.sockets[0].emit('cancel', { runId: 'run-hang' });
    await waitFor(() => !alive(pid), 'morte del processo');
    await waitFor(() => server.events.some((e) => e.event.type === 'error'), 'evento error');
    await waitFor(() => inUso === 0, 'contatore run a zero');
  });

  test('stop: uccide i run in corso', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-stop', prompt: 'hang', token: 'jwt' });
    const pid = await waitFor(() => pidOf('hang'), 'avvio del processo');
    bridge.stop();
    await waitFor(() => !alive(pid), 'morte del processo dopo stop');
  });

  test('claude che esce senza risposta: evento error con codice e stderr', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-boom', prompt: 'boom', token: 'jwt' });
    const e = await waitFor(() => server.events.find((x) => x.event.type === 'error'), 'evento error');
    assert.match(e.event.message, /codice 3/);
    assert.match(e.event.message, /esploso/);
  });

  test('sessione non trovata: riparte senza --resume e non mostra l\'errore', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-resume', prompt: 'riprendi', token: 'jwt', sessionId: 'missing' });
    await waitFor(() => server.events.some((e) => e.event.type === 'done'), 'evento done');
    const dones = server.events.filter((e) => e.event.type === 'done');
    assert.equal(dones.length, 1);
    assert.equal(dones[0].event.isError, false);
    assert.deepEqual(calls().filter((c) => c.prompt === 'riprendi').map((c) => c.resume), ['missing', null]);
  });

  test('sessione non trovata: onRun segnala un solo run, chiuso una volta', async () => {
    server = await startServer();
    const conteggi = [];
    ({ p: bridge } = start({ onRun: (n) => conteggi.push(n) }));
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-resume2', prompt: 'riprendi2', token: 'jwt', sessionId: 'missing' });
    await waitFor(() => server.events.some((e) => e.event.type === 'done'), 'evento done');
    await sleep(300);
    assert.deepEqual(conteggi, [1, 0]);
  });

  test('errore diverso da sessione mancante: nessun nuovo tentativo, errore mostrato', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-other', prompt: 'altro', token: 'jwt', sessionId: 'other' });
    const e = await waitFor(() => server.events.find((x) => x.event.type === 'done'), 'evento done');
    assert.equal(e.event.isError, true);
    await sleep(300);
    assert.deepEqual(calls().filter((c) => c.prompt === 'altro').map((c) => c.resume), ['other']);
  });

  test('connessione persa: i run in corso vengono annullati', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-drop', prompt: 'hang', token: 'jwt' });
    const pid = await waitFor(() => pidOf('hang'), 'avvio del processo');
    server.sockets[0].conn.close();
    await waitFor(() => !alive(pid), 'morte del processo dopo la perdita di connessione');
  });

  test('tetto di run concorrenti: oltre il limite risponde con errore senza avviare claude', async () => {
    server = await startServer();
    ({ p: bridge } = start({ maxRuns: 1 }));
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-a', prompt: 'hang', token: 'jwt' });
    const pid = await waitFor(() => pidOf('hang'), 'primo run avviato');
    server.sockets[0].emit('run', { runId: 'run-b', prompt: 'secondo', token: 'jwt' });
    const e = await waitFor(() => server.events.find((x) => x.runId === 'run-b'), 'errore del secondo run');
    assert.equal(e.event.type, 'error');
    assert.match(e.event.message, /troppe richieste/i);
    assert.equal(calls().some((c) => c.prompt === 'secondo'), false);
    assert.ok(alive(pid), 'il primo run continua');
  });

  test('cancel subito dopo run (processo non ancora avviato): il run non parte o viene ucciso', async () => {
    server = await startServer();
    ({ p: bridge } = start());
    await waitFor(connected, 'connessione');
    server.sockets[0].emit('run', { runId: 'run-fast', prompt: 'hang', token: 'jwt' });
    server.sockets[0].emit('cancel', { runId: 'run-fast' });
    await sleep(1500);
    const pid = pidOf('hang');
    if (pid) assert.equal(alive(pid), false);
  });
});
