import type { StreamEvent } from './types';

const KNOWN = new Set(['start', 'status', 'token', 'refusal', 'sql_final', 'plan', 'result', 'trace', 'chart', 'done', 'error']);

/** Incremental parser for text/event-stream. Feed it chunks; it returns the events completed by each. */
export function createParser() {
  let buffer = '';
  return (chunk: string): StreamEvent[] => {
    buffer += chunk;
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    const events: StreamEvent[] = [];
    for (const block of blocks) {
      let type = 'message';
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) type = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!KNOWN.has(type) || !data.length) continue;
      try {
        events.push({ type, data: JSON.parse(data.join('\n')) } as StreamEvent);
      } catch {
        // A damaged event is dropped; the end of stream check reports a broken run.
      }
    }
    return events;
  };
}

export async function readStream(body: ReadableStream<Uint8Array>, onEvent: (e: StreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parse = createParser();
  for (;;) {
    const { done, value } = await reader.read();
    const chunk = done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true });
    for (const event of parse(chunk)) onEvent(event);
    if (done) return;
  }
}
