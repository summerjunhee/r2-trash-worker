// 압축하지 않는(stored) ZIP 을 흘려보낸다. 파일 내용을 모으지 않고 지나가는 동안 CRC 만 계산한다.
// 크기를 미리 알 수 있어서 Content-Length 를 줄 수 있고, 브라우저가 남은 시간을 보여 준다.
// ZIP64 는 쓰지 않으므로 부르는 쪽이 4GB 와 파일 수를 제한해야 한다.

export interface ZipEntry {
  name: string;
  size: number;
  modified: Date;
  open: () => Promise<ReadableStream<Uint8Array>>;
}

// 데이터 설명자를 뒤에 쓴다(3), 이름은 UTF-8(11)
const FLAGS = 0x0808;
const LOCAL = 30;
const DESCRIPTOR = 16;
const CENTRAL = 46;
const END = 22;

const encoder = new TextEncoder();

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(crc: number, chunk: Uint8Array) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.length; i++) c = TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(date: Date) {
  const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const day = (Math.max(date.getUTCFullYear() - 1980, 0) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  return [time, day] as const;
}

// [바이트 수, 값] 목록을 리틀 엔디언으로 이어 붙인다
function record(fields: [2 | 4, number][], name?: Uint8Array) {
  const length = fields.reduce((sum, [bytes]) => sum + bytes, 0);
  const out = new Uint8Array(length + (name?.length ?? 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [bytes, value] of fields) {
    if (bytes === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value >>> 0, true);
    at += bytes;
  }
  if (name) out.set(name, length);
  return out;
}

export const zipLength = (entries: { name: string; size: number }[]) =>
  entries.reduce((sum, e) => sum + LOCAL + DESCRIPTOR + CENTRAL + 2 * encoder.encode(e.name).length + e.size, END);

export async function writeZip(entries: ZipEntry[], out: WritableStream<Uint8Array>) {
  const writer = out.getWriter();
  const directory: Uint8Array[] = [];
  let offset = 0;
  const write = async (chunk: Uint8Array) => {
    offset += chunk.length;
    await writer.write(chunk);
  };

  try {
    for (const entry of entries) {
      const name = encoder.encode(entry.name);
      const [time, day] = dosTime(entry.modified);
      const start = offset;
      await write(
        record([[4, 0x04034b50], [2, 20], [2, FLAGS], [2, 0], [2, time], [2, day], [4, 0], [4, 0], [4, 0], [2, name.length], [2, 0]], name),
      );

      let crc = 0;
      let size = 0;
      const reader = (await entry.open()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        crc = crc32(crc, value);
        size += value.length;
        await write(value);
      }
      // 그 사이 파일이 바뀌면 길이가 어긋나므로 깨진 ZIP 을 주지 않고 끊는다
      if (size !== entry.size) throw new Error(`내려받는 동안 파일이 바뀌었습니다: ${entry.name}`);

      await write(record([[4, 0x08074b50], [4, crc], [4, size], [4, size]]));
      directory.push(
        record(
          [[4, 0x02014b50], [2, 20], [2, 20], [2, FLAGS], [2, 0], [2, time], [2, day], [4, crc], [4, size], [4, size], [2, name.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, start]],
          name,
        ),
      );
    }

    const directoryStart = offset;
    for (const item of directory) await write(item);
    await write(
      record([[4, 0x06054b50], [2, 0], [2, 0], [2, directory.length], [2, directory.length], [4, offset - directoryStart], [4, directoryStart], [2, 0]]),
    );
    await writer.close();
  } catch (err) {
    await writer.abort(err).catch(() => {});
    throw err;
  }
}
