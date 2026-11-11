const $ = (id) => document.getElementById(id);
let state = null;

const NS = 'http://www.w3.org/2000/svg';
const icon = (d) => {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p);
  return svg;
};
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
const CROSS = 'M6 6l12 12M18 6L6 18';
const TRASH = 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3';

const PHRASE = {
  off: ['', 'Spento'],
  connecting: ['wait', 'Mi sto collegando…'],
  connected: ['ok', 'Collegato'],
  error: ['err', 'Non riesco a collegarmi, riprovo'],
};

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function connectionCard(c, claudeOk) {
  const [cls, text] = PHRASE[c.status] ?? PHRASE.off;
  const row = el('div', 'conn');
  const info = el('div', 'info');
  const pill = el('span', 'pill ' + cls);
  pill.append(el('i'), document.createTextNode(c.status === 'connected' && c.inUse ? `Sto lavorando per te… (${c.inUse} di ${c.maxRuns})` : text));
  info.append(el('div', 'name', c.name), el('div', 'address', `${c.user} · ${c.server}`), pill);
  if (c.lastError) info.append(el('div', 'run-error', `Ultima richiesta non riuscita: ${c.lastError}`));
  info.title = c.detail || c.server;

  const sw = el('button', 'switch');
  sw.type = 'button';
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(c.enabled));
  sw.setAttribute('aria-label', `${c.enabled ? 'Spegni' : 'Accendi'} ${c.name}`);
  sw.disabled = !claudeOk;
  sw.onclick = () => window.tunnet.setEnabled(c.id, !c.enabled);

  const remove = el('button', 'icon');
  remove.type = 'button';
  remove.title = 'Rimuovi';
  remove.setAttribute('aria-label', `Rimuovi ${c.name}`);
  remove.append(icon(TRASH));
  remove.onclick = () => { if (confirm(`Rimuovere "${c.name}"?`)) window.tunnet.removeConnection(c.id); };

  row.append(info, sw, remove);
  return row;
}

function summary(connections, claude) {
  const enabled = connections.filter((c) => c.enabled);
  const ok = enabled.filter((c) => c.status === 'connected').length;
  if (claude.status === 'missing') return ['err', 'Manca Claude', 'Chiedi al reparto IT di installarlo su questo computer.'];
  if (claude.status === 'notLoggedIn') return ['err', 'Serve accedere a Claude', 'Premi "Accedi a Claude" qui sotto.'];
  if (claude.status === 'checking') return ['wait', 'Controllo…', ''];
  if (!connections.length) return ['wait', 'Quasi pronto', 'Aggiungi la tua prima applicazione.'];
  if (!enabled.length) return ['', 'Tutto spento', "L'assistente AI non funziona finché non accendi un'applicazione."];
  if (ok === enabled.length) return ['ok', 'Tutto pronto', enabled.length === 1 ? "Puoi usare l'assistente AI." : `${ok} applicazioni collegate.`];
  if (enabled.some((c) => c.status === 'error') && !ok) return ['err', 'Non riesco a collegarmi', 'Controlla la rete: riprovo da solo.'];
  return ['wait', 'Mi sto collegando…', `${ok} di ${enabled.length} collegate.`];
}

function render(next) {
  state = next;
  const { connections, claude, autoStart, presets } = state;
  const claudeOk = claude.status === 'ok';

  const [sc, st, sx] = summary(connections, claude);
  $('summary').className = 'summary ' + sc;
  $('summary-title').textContent = st;
  $('summary-text').textContent = sx;

  const notice = $('notice');
  notice.hidden = !state.notice;
  notice.textContent = !state.notice ? '' : state.notice.kind === 'corrupt'
    ? `Il file delle impostazioni era danneggiato: ho ripartito da zero e conservato una copia${state.notice.file ? ` (${state.notice.file})` : ''}. Aggiungi di nuovo le applicazioni.`
    : `Non riesco a salvare le impostazioni (${state.notice.detail}): le modifiche andranno perse alla chiusura.`;

  const sp = $('claude-check');
  sp.className = 'check ' + (claudeOk ? 'ok' : claude.status === 'checking' ? 'wait' : 'err');
  sp.replaceChildren(claudeOk ? icon(CHECK) : claude.status === 'checking' ? icon('M12 7v5l3 2') : icon(CROSS));
  $('claude-text').textContent = {
    ok: 'Installato e collegato',
    checking: 'Controllo…',
    missing: 'Non installato su questo computer',
    notLoggedIn: "Installato, ma manca l'accesso",
  }[claude.status];
  const c = $('claude-action');
  c.hidden = claudeOk || claude.status === 'checking';
  c.textContent = claude.status === 'missing' ? 'Ricontrolla' : 'Accedi a Claude';

  $('list').replaceChildren(...connections.map((x) => connectionCard(x, claudeOk)));
  $('list-card').hidden = connections.length === 0 && !$('form').hidden;
  $('empty').hidden = connections.length > 0;
  $('auto').setAttribute('aria-checked', String(autoStart));
  $('code').textContent = state.code;

  const sel = $('preset');
  if (sel.options.length !== presets.length + 1) {
    sel.replaceChildren(sel.options[0], ...presets.map((x, i) => Object.assign(document.createElement('option'), { value: String(i), textContent: x.name })));
  }
  $('preset-row').hidden = presets.length === 0;
}

function closeForm() { $('form').hidden = true; $('open-form').hidden = false; $('form-error').textContent = ''; if (state) render(state); }

$('claude-action').onclick = () => (state.claude.status === 'missing' ? window.tunnet.recheckClaude() : window.tunnet.loginClaude());
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(state.code); $('copy').textContent = 'Copiato'; } catch { $('copy').textContent = 'Seleziona e copia'; }
  setTimeout(() => { $('copy').textContent = 'Copia'; }, 1800);
};
$('auto').onclick = () => window.tunnet.setAutoStart($('auto').getAttribute('aria-checked') !== 'true');
$('open-form').onclick = () => { $('form').hidden = false; $('open-form').hidden = true; if (state) render(state); $('name').focus(); };
$('cancel').onclick = closeForm;
$('preset').onchange = (e) => {
  const x = state.presets[Number(e.target.value)];
  if (e.target.value !== '' && x) { $('name').value = x.name; $('server').value = x.server; }
};
$('form').onsubmit = async (e) => {
  e.preventDefault();
  $('form-error').textContent = 'Controllo…';
  const r = await window.tunnet.addConnection({ name: $('name').value, server: $('server').value, user: $('user').value, password: $('password').value });
  $('form-error').textContent = r.error ?? '';
  if (!r.error) { $('form').reset(); closeForm(); }
};
window.tunnet.onState(render);
window.tunnet.state().then(render);

// ---- Activity tab: request terminal
const term = $('term');
let paused = false, unread = 0, rows = 0;
const MAX_ROWS = 500;
const clock = (t) => new Date(t).toLocaleTimeString('it-IT', { hour12: false });
function trafficRow(v) {
  const entry = el('div', 'entry');
  const r = el('div', `row ${v.dir}${v.error ? ' err' : ''}`);
  const arrow = { in: '←', out: '→', sys: '•' }[v.dir];
  const type = [v.type, v.detail && `(${v.detail})`].filter(Boolean).join(' ');
  r.append(el('span', 'time', clock(v.ts)), el('span', 'dir', arrow), el('span', 'conn-name', v.conn), el('span', 'type', type));
  if (v.runId) r.append(el('span', 'conn-name', `#${v.runId}`));
  if (v.ms !== undefined) r.append(el('span', 'ms', v.ms < 1000 ? `${v.ms} ms` : `${(v.ms / 1000).toFixed(1)} s`));
  entry.append(r);
  if (v.content) {
    r.classList.add('expandable');
    r.tabIndex = 0;
    r.setAttribute('role', 'button');
    r.setAttribute('aria-expanded', 'false');
    r.prepend(el('span', 'arrow', '▸'));
    const pre = el('pre', 'content', v.content);
    pre.hidden = true;
    const toggle = () => { pre.hidden = !pre.hidden; r.setAttribute('aria-expanded', String(!pre.hidden)); r.firstChild.textContent = pre.hidden ? '▸' : '▾'; };
    r.onclick = toggle;
    r.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
    entry.append(pre);
  }
  return entry;
}
function addTraffic(v) {
  if (paused) return;
  const atBottom = term.scrollHeight - term.scrollTop - term.clientHeight < 30;
  term.querySelector('.empty')?.remove();
  term.append(trafficRow(v));
  if (++rows > MAX_ROWS) { term.firstChild.remove(); rows--; }
  if (atBottom) term.scrollTop = term.scrollHeight;
  if ($('view-activity').hidden) { unread++; $('tab-unread').textContent = unread > 99 ? '99+' : unread; $('tab-unread').hidden = false; }
}
function emptyTerm() { rows = 0; term.replaceChildren(el('div', 'empty', 'In attesa di richieste…')); }
function showTab(activity) {
  $('view-activity').hidden = !activity; $('view-conn').hidden = activity;
  $('tab-activity').setAttribute('aria-selected', String(activity)); $('tab-conn').setAttribute('aria-selected', String(!activity));
  if (activity) { unread = 0; $('tab-unread').hidden = true; term.scrollTop = term.scrollHeight; }
}
$('tab-conn').onclick = () => showTab(false);
$('tab-activity').onclick = () => showTab(true);
$('pause').onclick = async () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Riprendi' : 'Pausa';
  if (!paused) { emptyTerm(); (await window.tunnet.traffic()).forEach(addTraffic); }
};
$('clear').onclick = async () => { await window.tunnet.clearTraffic(); emptyTerm(); };
emptyTerm();
window.tunnet.onTraffic(addTraffic);
window.tunnet.traffic().then((v) => { if (v.length) term.replaceChildren(); rows = 0; v.forEach(addTraffic); });
