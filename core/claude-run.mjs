import spawn from 'cross-spawn';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createTranslator } from './stream-json.mjs';

// Name under which the remote MCP server is registered for claude; tool names become `mcp__<name>__<tool>`.
const MCP_SERVER = 'tunnet';

/** Error of `claude --resume` when the session does not exist on this PC. */
export const isSessionMissing = (text) => /no conversation found/i.test(String(text ?? ''));

/**
 * Like ChatService, but streaming. See the comments in chat.service.ts for why each flag is there.
 * If the session to resume does not exist on this PC (born on the server or on another PC) it starts over:
 * the first attempt's error never reaches `onEvent` and `onClose` fires once, when the last process ends.
 */
export async function runClaude(opts) {
  const { sessionId, onEvent, onClose } = opts;
  if (!sessionId) return spawnClaude(opts);
  let current;
  let cancelled = false;
  let retrying = false;
  current = await spawnClaude({
    ...opts,
    onEvent: (e) => {
      if (e.type === 'done' && e.isError && !cancelled && !retrying && isSessionMissing(e.reply)) {
        retrying = true;
        console.log('[bridge] sessione non trovata su questo PC, riparto senza --resume');
        spawnClaude({ ...opts, sessionId: undefined })
          .then((r) => { current = r; if (cancelled) r.cancel(); })
          .catch((err) => { onEvent({ type: 'error', message: String(err.message ?? err) }); onClose?.(); });
        return;
      }
      onEvent(e);
    },
    onClose: () => { if (!retrying) onClose?.(); },
  });
  return { cancel: () => { cancelled = true; current.cancel(); } };
}

async function spawnClaude({ prompt, token, mcpUrl, sessionId, onEvent, onClose }) {
  const workDir = await mkdtemp(join(tmpdir(), 'tunnet-ai-'));
  const configPath = join(workDir, 'mcp-config.json');
  await writeFile(configPath, JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }));
  const args = [
    '-p', prompt.replace(/\s+/g, ' ').trim(),
    '--mcp-config', configPath, '--strict-mcp-config',
    '--allowedTools', `mcp__${MCP_SERVER}`,
    '--permission-mode', 'auto',
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--restricted',
    '--tools', '',
  ];
  if (sessionId) args.push('--resume', sessionId);

  const child = spawn('claude', args, { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  const translate = createTranslator();
  let finished = false;
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (process.env.SMLBI_DEBUG) console.log('[claude]', line.slice(0, 3000));
    for (const e of translate(line)) {
      if (e.type === 'done') finished = true;
      onEvent(e);
    }
  });
  const close = async () => { await rm(workDir, { recursive: true, force: true }).catch(() => {}); onClose?.(); };
  child.on('error', async (err) => {
    onEvent({ type: 'error', message: err.code === 'ENOENT' ? 'Comando "claude" non trovato su questo PC' : String(err.message) });
    finished = true;
    await close();
  });
  child.on('close', async (code) => {
    if (!finished) onEvent({ type: 'error', message: `claude terminato (codice ${code}) ${stderr.trim().split('\n').slice(-3).join(' ')}`.trim() });
    await close();
  });

  return { cancel: () => killTree(child) };
}

/** On Windows `child.kill()` does not kill children: taskkill /T is needed. Elsewhere, the process group. */
export function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }
}
