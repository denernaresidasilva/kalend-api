import { describe, expect, it } from 'vitest';
import { boundedVoiceNote } from './voice-note.js';

function page(
  index: number,
  flags: number,
  samples: bigint,
  packet: Buffer,
  serial = 1,
) {
  const header = Buffer.alloc(28);
  header.write('OggS');
  header[5] = flags;
  header.writeBigInt64LE(samples, 6);
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(index, 18);
  header[26] = 1;
  header[27] = packet.length;
  return Buffer.concat([header, packet]);
}

const headers = [
  page(0, 2, 0n, Buffer.concat([Buffer.from('OpusHead'), Buffer.alloc(11)])),
  page(1, 0, 0n, Buffer.from('OpusTags')),
];

describe('voice note limits', () => {
  it('accepts one bounded Ogg Opus stream', () => {
    expect(
      boundedVoiceNote(
        Buffer.concat([...headers, page(2, 4, 960n, Buffer.from([0x78, 0]))]),
      ),
    ).toBe(1);
  });
  it('rejects oversized audio, broken streams and inflated duration', () => {
    expect(() => boundedVoiceNote(Buffer.alloc(192001))).toThrow(
      'AI_AUDIO_INVALID',
    );
    for (const last of [
      page(2, 0, 960n, Buffer.from([0x78, 0])),
      page(2, 4, 2_880_001n, Buffer.from([0x78, 0])),
      page(2, 4, 960n, Buffer.from([0x78, 0]), 9),
    ])
      expect(() => boundedVoiceNote(Buffer.concat([...headers, last]))).toThrow(
        'AI_AUDIO_INVALID',
      );
  });
});
