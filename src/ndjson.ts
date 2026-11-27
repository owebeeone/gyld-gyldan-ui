import { GlialStreamAdapter, fromUtf8, utf8 } from '@owebeeone/glial-runtime';

export async function* frames(body: ReadableStream<Uint8Array>, maxFrame: number) {
  const reader = body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
  const stream = new GlialStreamAdapter(1);
  const readerId = 'browser';
  stream.read(readerId);
  let remainder = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      remainder += value;
      for (let newline = remainder.indexOf('\n'); newline !== -1; newline = remainder.indexOf('\n')) {
        if (newline > maxFrame) throw new Error('Glade frame exceeds the receive limit.');
        stream.push(utf8(remainder.slice(0, newline)));
        remainder = remainder.slice(newline + 1);
        const batch = stream.read(readerId);
        if (batch.state === 'dropped') throw new Error('Glade stream fell behind.');
        for (const record of batch.records) yield fromUtf8(record.payload);
      }
      if (remainder.length > maxFrame) throw new Error('Glade frame exceeds the receive limit.');
    }
    if (remainder) throw new Error('Glade stream closed with an incomplete frame.');
  } finally {
    stream.dispatch({ type: 'end_stream', stream_id: readerId });
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
