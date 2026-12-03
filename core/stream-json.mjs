/**
 * Translates the lines of `claude --output-format stream-json --verbose --include-partial-messages`
 * into protocol events (AgentEvent). claude's schema is not fully documented
 * (anthropics/claude-code#24596): only the fields we need are read and everything else is
 * ignored, so a new field does not break the chat.
 */
export function createTranslator() {
  const tools = new Map(); // tool_use id -> name
  let sessionId;
  let text = '';

  return function translate(line) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return [];
    }
    if (!m || typeof m !== 'object') return [];
    if (m.session_id) sessionId = m.session_id;

    if (m.type === 'stream_event') {
      const d = m.event?.delta;
      if (m.event?.type === 'content_block_delta' && d?.type === 'text_delta' && d.text) {
        text += d.text;
        return [{ type: 'text', text: d.text }];
      }
      if (m.event?.type === 'content_block_delta' && d?.type === 'thinking_delta' && d.thinking) {
        return [{ type: 'thinking', text: d.thinking }];
      }
      return [];
    }
    if (m.type === 'assistant') {
      const out = [];
      for (const b of m.message?.content ?? []) {
        if (b.type === 'tool_use') {
          tools.set(b.id, b.name);
          out.push(withDetail({ type: 'tool', id: b.id, name: shortToolName(b.name), phase: 'start' }, 'input', clip(b.input, 2000)));
        }
      }
      return out;
    }
    if (m.type === 'user') {
      const out = [];
      for (const b of m.message?.content ?? []) {
        if (b.type === 'tool_result') {
          out.push(withDetail({ type: 'tool', id: b.tool_use_id, name: shortToolName(tools.get(b.tool_use_id) ?? '?'), phase: 'end', isError: Boolean(b.is_error) }, 'output', clip(resultText(b.content), 4000)));
        }
      }
      return out;
    }
    if (m.type === 'result') {
      return [{ type: 'done', sessionId: m.session_id ?? sessionId ?? '', reply: m.result || text || '(nessuna risposta)', isError: Boolean(m.is_error) }];
    }
    return [];
  };
}

/** Testo di un tool_result: stringa o elenco di blocchi `{type:'text', text}`. */
function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('');
  return undefined;
}

/** Aggiunge il campo solo se c'è (niente chiavi undefined sul filo). */
function withDetail(e, k, v) {
  if (v !== undefined) e[k] = v;
  return e;
}

/** Limita la dimensione di ciò che va al browser: input come oggetto, output come testo (oltre il limite, troncato). */
function clip(v, max) {
  if (v === undefined || v === null) return undefined;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s.length <= max) return v;
  return typeof v === 'string' ? `${s.slice(0, max)}…` : { _troncato: `${s.slice(0, max)}…` };
}

/** `mcp__tunnet__add_widget` -> `add_widget` */
export function shortToolName(name) {
  return String(name).replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
}
