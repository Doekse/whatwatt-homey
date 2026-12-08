import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'stream';
import { parseSSE, toAsyncIterable } from '../lib/common/sse';

test('parseSSE returns complete events and keeps the incomplete tail', () => {
  const { events, remainder } = parseSSE('event: live\ndata: {"a":1}\n\nevent: live\ndata: {"b"');
  assert.deepEqual(events, [{ event: 'live', data: '{"a":1}' }]);
  assert.equal(remainder, 'event: live\ndata: {"b"');
});

test('parseSSE resumes when the tail is prepended to the next chunk', () => {
  const first = parseSSE('event: live\ndata: {"a"');
  assert.deepEqual(first.events, []);
  const second = parseSSE(`${first.remainder}:1}\n\n`);
  // A buffer ending exactly on a blank line leaves an empty remainder.
  assert.deepEqual(second.events, [{ event: 'live', data: '{"a":1}' }]);
  assert.equal(second.remainder, '');
});

test('parseSSE defaults the event type to "message" and joins multi-line data', () => {
  const { events } = parseSSE('data: one\ndata: two\n\ntail');
  assert.deepEqual(events, [{ event: 'message', data: 'one\ntwo' }]);
});

test('parseSSE ignores comment lines and handles CRLF inside a block', () => {
  const { events } = parseSSE(': keepalive\r\nevent: live\r\ndata: x\n\ntail');
  assert.deepEqual(events, [{ event: 'live', data: 'x' }]);
});

test('toAsyncIterable passes Node streams through', async () => {
  const chunks: unknown[] = [];
  for await (const c of toAsyncIterable(Readable.from(['a', 'b']))) chunks.push(c);
  assert.deepEqual(chunks, ['a', 'b']);
});

test('toAsyncIterable reads Web ReadableStreams', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
      controller.enqueue(new Uint8Array([2]));
      controller.close();
    },
  });
  const chunks: number[][] = [];
  for await (const c of toAsyncIterable(body)) chunks.push(Array.from(c as Uint8Array));
  assert.deepEqual(chunks, [[1], [2]]);
});

test('toAsyncIterable rejects empty and unsupported bodies', () => {
  assert.throws(() => toAsyncIterable(null), /Response body is empty/);
  assert.throws(() => toAsyncIterable({} as never), /Unsupported stream type/);
});
