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
    [{ type: 'tool', id: 'a', name: 'add_widget', phase: 'start' }],
  );
  assert.deepEqual(
    t(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true }] } })),
    [{ type: 'tool', id: 'a', name: 'add_widget', phase: 'end', isError: true }],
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

test('pensiero e dettagli dello strumento', () => {
  const t = createTranslator();
  assert.deepEqual(
    t(line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'valuto' } } })),
    [{ type: 'thinking', text: 'valuto' }],
  );
  assert.deepEqual(
    t(line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u1', name: 'mcp__flowline__add_node', input: { type: 'LOOP' } }] } })),
    [{ type: 'tool', id: 'u1', name: 'add_node', phase: 'start', input: { type: 'LOOP' } }],
  );
  assert.deepEqual(
    t(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'text', text: '{"ok":true}' }] }] } })),
    [{ type: 'tool', id: 'u1', name: 'add_node', phase: 'end', isError: false, output: '{"ok":true}' }],
  );
  const big = t(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'x'.repeat(9000) }] } }));
  assert.equal(big[0].output.length, 4001);
});
