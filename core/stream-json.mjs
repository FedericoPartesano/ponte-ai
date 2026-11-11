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
      return [];
    }
    if (m.type === 'assistant') {
      const out = [];
      for (const b of m.message?.content ?? []) {
        if (b.type === 'tool_use') {
          tools.set(b.id, b.name);
          out.push({ type: 'tool', name: shortToolName(b.name), phase: 'start' });
        }
      }
      return out;
    }
    if (m.type === 'user') {
      const out = [];
      for (const b of m.message?.content ?? []) {
        if (b.type === 'tool_result') {
          out.push({ type: 'tool', name: shortToolName(tools.get(b.tool_use_id) ?? '?'), phase: 'end', isError: Boolean(b.is_error) });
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

/** `mcp__tunnet__add_widget` -> `add_widget` */
export function shortToolName(name) {
  return String(name).replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
}
