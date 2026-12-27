import { describe, expect, it } from 'vitest';
import { createParser } from './stream';

describe('createParser', () => {
  it('joins events split across chunks and ignores unknown ones', () => {
    const parse = createParser();
    expect(parse('event: token\ndata: {"text":"SEL')).toEqual([]);
    const out = parse('ECT"}\r\n\r\nevent: ping\ndata: {}\n\nevent: done\ndata: {"tokens":1}\n\n');
    expect(out.map((e) => e.type)).toEqual(['token', 'done']);
    expect((out[0].data as unknown as { text: string }).text).toBe('SELECT');
  });
});
