import { BadRequestException } from '@nestjs/common';

export const MAX_VOICE_BYTES = 192_000;
export const MAX_VOICE_SECONDS = 60;

export function isOpusMime(value: unknown) {
  return (
    typeof value === 'string' &&
    /^audio\/ogg(?:;\s*codecs=opus)?$/i.test(value.trim())
  );
}

/** One non-chained Ogg Opus stream. Ogg Opus granule positions run at 48 kHz. */
export function boundedVoiceNote(audio: Buffer) {
  const invalid = () => new BadRequestException('AI_AUDIO_INVALID');
  if (audio.length < 48 || audio.length > MAX_VOICE_BYTES) throw invalid();
  let packetCount = 0,
    packetOffset = 0,
    packetMs = 0;
  let header: number[] = [];
  let offset = 0,
    serial: number | undefined,
    sequence = 0,
    samples = 0n,
    ended = false;
  while (offset < audio.length) {
    if (
      ended ||
      offset + 27 > audio.length ||
      audio.toString('ascii', offset, offset + 4) !== 'OggS' ||
      audio[offset + 4] !== 0
    )
      throw invalid();
    const flags = audio[offset + 5];
    const stream = audio.readUInt32LE(offset + 14);
    const index = audio.readUInt32LE(offset + 18);
    const segmentCount = audio[offset + 26];
    const headerEnd = offset + 27 + segmentCount;
    if (!segmentCount || headerEnd > audio.length || index !== sequence++)
      throw invalid();
    let length = 0;
    for (let i = offset + 27; i < headerEnd; i++) length += audio[i];
    if (headerEnd + length > audio.length) throw invalid();
    if (serial === undefined) {
      if (
        !(flags & 2) ||
        length < 19 ||
        audio.toString('ascii', headerEnd, headerEnd + 8) !== 'OpusHead'
      )
        throw invalid();
      serial = stream;
    } else if (serial !== stream || flags & 2) throw invalid();
    let payload = headerEnd;
    for (let i = offset + 27; i < headerEnd; i++) {
      const bytes = audio[i];
      if (
        (flags & 1) !== (packetOffset > 0 && i === offset + 27 ? 1 : 0) &&
        i === offset + 27
      )
        throw invalid();
      for (let next = 0; next < bytes && header.length < 8; next++)
        header.push(audio[payload + next]);
      packetOffset += bytes;
      payload += bytes;
      if (bytes === 255) continue;
      if (packetCount++ < 2) {
        if (
          Buffer.from(header).toString('ascii') !==
          (packetCount === 1 ? 'OpusHead' : 'OpusTags')
        )
          throw invalid();
      } else {
        if (header.length === 0) throw invalid();
        const config = header[0] >> 3;
        const code = header[0] & 3;
        if (code === 3 && header.length < 2) throw invalid();
        const frames = code === 0 ? 1 : code === 3 ? header[1] & 63 : 2;
        const frame =
          config >= 16
            ? [2.5, 5, 10, 20][config & 3]
            : config >= 12
              ? [10, 20][config & 1]
              : [10, 20, 40, 60][config & 3];
        if (!frames || frames * frame > 120) throw invalid();
        packetMs += frames * frame;
        if (packetMs > MAX_VOICE_SECONDS * 1000) throw invalid();
      }
      packetOffset = 0;
      header = [];
    }
    const granule = audio.readBigInt64LE(offset + 6);
    if (granule !== -1n) {
      if (granule < samples || granule > BigInt(MAX_VOICE_SECONDS * 48000))
        throw invalid();
      samples = granule;
    }
    ended = !!(flags & 4);
    offset = headerEnd + length;
  }
  if (!ended || packetOffset || packetCount < 3 || samples <= 0n)
    throw invalid();
  return Math.ceil(Number(samples) / 48000);
}
