import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranslator } from './stream-json.mjs';

const line = (o) => JSON.stringify(o);

test('testo, strumento, fine', () => {
  const t = createTranslator();
  assert.deepEqual(t(line({ type: 'system', subtype: 'init', session_id: 's1' })), []);
  assert.deepEqual(
    t(line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ciao' } } })),
    [{ type: 'text', text: 'Ciao' }],
  );
  assert.deepEqual(
    t(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'mcp__tunnet__add_widget' }] } })),
    [{ type: 'tool', name: 'add_widget', phase: 'start' }],
  );
  assert.deepEqual(
    t(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true }] } })),
    [{ type: 'tool', name: 'add_widget', phase: 'end', isError: true }],
  );
  assert.deepEqual(t(line({ type: 'result', result: 'fatto', session_id: 's1', is_error: false })), [
    { type: 'done', sessionId: 's1', reply: 'fatto', isError: false },
  ]);
});

test('righe non JSON o sconosciute si ignorano', () => {
  const t = createTranslator();
  assert.deepEqual(t('non json'), []);
  assert.deepEqual(t(line({ type: 'qualcosa_di_nuovo' })), []);
});
