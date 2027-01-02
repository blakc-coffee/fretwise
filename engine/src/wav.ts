import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/** Random-access bytes, so a WAV is never loaded whole when it comes from disk. */
export interface ByteSource {
  readonly size: number;
  read(target: Buffer, position: number): number;
}

export type WavInput = string | Uint8Array;

export interface WavInfo {
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: number;
  readonly float: boolean;
  /** Samples per channel. */
  readonly length: number;
  readonly dataOffset: number;
}

export function withWavSource<T>(input: WavInput, use: (source: ByteSource) => T): T {
  if (typeof input !== 'string') {
    return use({
      size: input.length,
      read(target, position) {
        const part = input.subarray(position, position + target.length);
        target.set(part);
        return part.length;
      },
    });
  }
  const fd = openSync(input, 'r');
  try {
    return use({
      size: fstatSync(fd).size,
      read(target, position) {
        let done = 0;
        while (done < target.length) {
          const n = readSync(fd, target, done, target.length - done, position + done);
          if (n === 0) break;
          done += n;
        }
        return done;
      },
    });
  } finally {
    closeSync(fd);
  }
}

export function readWavInfo(source: ByteSource): WavInfo {
  const head = Buffer.alloc(12);
  if (source.read(head, 0) < 12 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }
  let format: Omit<WavInfo, 'length' | 'dataOffset'> | null = null;
  const chunk = Buffer.alloc(8);
  for (let pos = 12; pos + 8 <= source.size; ) {
    source.read(chunk, pos);
    const id = chunk.toString('latin1', 0, 4);
    const size = chunk.readUInt32LE(4);
    pos += 8;
    if (id === 'fmt ') {
      const fmt = Buffer.alloc(Math.min(size, 40));
      if (fmt.length < 16 || source.read(fmt, pos) < fmt.length) throw new Error('Truncated WAV fmt chunk');
      let tag = fmt.readUInt16LE(0);
      if (tag === 0xfffe && fmt.length >= 26) tag = fmt.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE
      const channels = fmt.readUInt16LE(2);
      const sampleRate = fmt.readUInt32LE(4);
      const bitsPerSample = fmt.readUInt16LE(14);
      const float = tag === 3;
      if (!(tag === 1 && bitsPerSample === 16) && !(float && bitsPerSample === 32)) {
        throw new Error(`Unsupported WAV encoding (format ${tag}, ${bitsPerSample} bit): use 16-bit PCM or 32-bit float`);
      }
      if (channels < 1 || channels > 2) throw new Error(`Unsupported WAV channel count: ${channels}`);
      if (sampleRate < 8000 || sampleRate > 192_000) throw new Error(`Unsupported WAV sample rate: ${sampleRate}`);
      format = { sampleRate, channels, bitsPerSample, float };
    } else if (id === 'data') {
      if (!format) throw new Error('WAV data chunk precedes fmt chunk');
      // Tolerates streamed files whose declared size is too large.
      const bytes = Math.min(size, source.size - pos);
      return { ...format, length: Math.floor(bytes / (format.channels * (format.bitsPerSample / 8))), dataOffset: pos };
    }
    pos += size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}

const CHUNK_FRAMES = 16_384;

/** Yields consecutive mono blocks. The returned array is reused between iterations. */
export function* monoBlocks(source: ByteSource, info: WavInfo): Generator<Float32Array> {
  const { channels, float, length, dataOffset } = info;
  const width = info.bitsPerSample / 8;
  const stride = width * channels;
  const bytes = Buffer.alloc(CHUNK_FRAMES * stride);
  const mono = new Float32Array(CHUNK_FRAMES);
  for (let at = 0; at < length; at += CHUNK_FRAMES) {
    const count = Math.min(CHUNK_FRAMES, length - at);
    if (source.read(bytes.subarray(0, count * stride), dataOffset + at * stride) < count * stride) throw new Error('Truncated WAV data');
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        const p = i * stride + c * width;
        sum += float ? bytes.readFloatLE(p) : bytes.readInt16LE(p) / 32768;
      }
      if (!Number.isFinite(sum)) throw new Error('WAV contains non-finite samples');
      mono[i] = sum / channels;
    }
    yield mono.subarray(0, count);
  }
}
