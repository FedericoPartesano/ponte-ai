#!/usr/bin/env node
// Finto `claude` per i test: il comportamento dipende dal prompt (-p).
//   "hang": resta vivo fino a quando non viene ucciso; "boom": esce con errore senza `result`;
//   altro: risponde "ciao". Con --resume "missing" risponde "No conversation found", con "other" un errore qualunque.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const prompt = arg('-p') ?? '';
const resume = arg('--resume');
const dir = process.env.FAKE_CLAUDE_DIR;
const out = (obj) => console.log(JSON.stringify(obj));

if (dir) {
  writeFileSync(join(dir, `pid-${prompt}`), String(process.pid));
  appendFileSync(join(dir, 'calls.log'), `${JSON.stringify({ prompt, resume: resume ?? null })}\n`);
}

if (prompt === 'hang') {
  out({ type: 'system', session_id: 's-hang' });
  setInterval(() => {}, 1000);
} else if (prompt === 'boom') {
  process.stderr.write('esploso\n');
  process.exit(3);
} else if (resume === 'other') {
  out({ type: 'result', session_id: 'other', result: 'qualcosa e andato storto', is_error: true });
} else if (resume === 'missing') {
  out({ type: 'result', session_id: 'missing', result: 'No conversation found with session ID: missing', is_error: true });
} else {
  out({ type: 'stream_event', session_id: 's1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ci' } } });
  out({ type: 'result', session_id: 's1', result: 'ciao', is_error: false });
}
