/**
 * Server-Sent Events parsing helpers for the whatwatt live stream.
 */

import { Readable } from 'stream';

/** One parsed SSE event. */
export interface SseEvent {
  event: string;
  data: string;
}

/** Response bodies the stream reader accepts: Web streams and Node streams. */
type StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string> | Readable;

/**
 * Parses SSE format from a text buffer.
 * Chunks may split events across boundaries; remainder holds the incomplete tail
 * for prepending to the next chunk.
 *
 * @param buffer - Accumulated text
 */
export function parseSSE(buffer: string): { events: SseEvent[]; remainder: string } {
  const events: SseEvent[] = [];
  const blocks = buffer.split(/\n\n+/);
  const remainder = blocks.pop() || '';

  for (const block of blocks) {
    let eventType = 'message';
    let data = '';
    for (const line of block.split(/\r\n|\n/)) {
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data = (data ? `${data}\n` : '') + line.slice(5).trim();
      }
    }
    if (eventType || data) {
      events.push({ event: eventType, data });
    }
  }

  return { events, remainder };
}

/**
 * Normalizes response body to an async iterable for unified chunk consumption.
 * Supports Web ReadableStream and Node Readable; required for SSE parsing.
 *
 * @param body - Response body
 */
export function toAsyncIterable(body: StreamBody | null | undefined): AsyncIterable<Uint8Array | string> {
  if (!body) {
    throw new Error('Response body is empty');
  }
  if ('getReader' in body && typeof body.getReader === 'function') {
    const webBody = body;
    return (async function* webStream() {
      const reader = webBody.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    }());
  }
  if (Symbol.asyncIterator in body && typeof body[Symbol.asyncIterator] === 'function') {
    return body as AsyncIterable<Uint8Array | string>;
  }
  const duckTyped = body as { pipe?: unknown; on?: unknown };
  if (body instanceof Readable || (duckTyped.pipe && typeof duckTyped.on === 'function')) {
    const nodeBody = body as unknown as Readable;
    return (async function* nodeStream() {
      for await (const chunk of nodeBody) {
        yield chunk;
      }
    }());
  }
  throw new Error('Unsupported stream type: body.getReader is not a function');
}
