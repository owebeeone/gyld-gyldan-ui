import assert from 'node:assert/strict';
import test from 'node:test';
import { observeDirectGlade } from '../scripts/direct-glade-network.mjs';

const node = 'ws://127.0.0.1:12000/';

async function exercise(url = node) {
  const observers = new Map();
  const emit = (method, params) => observers.get(`Network.${method}`)(params);
  const monitor = await observeDirectGlade({
    observe: (event, listener) => observers.set(event, listener),
    send: async event => assert.equal(event, 'Network.enable'),
  }, node);
  emit('requestWillBeSent', { request: { method: 'GET', url: 'file:///viewer/index.html' } });
  emit('webSocketCreated', { requestId: 'glade', url });
  emit('webSocketHandshakeResponseReceived', { requestId: 'glade', response: { status: 101 } });
  for (const [event, frame] of [['webSocketFrameSent', [8, 1]], ['webSocketFrameReceived', [9, 2]]]) {
    emit(event, { requestId: 'glade', response: { opcode: 2, payloadData: Buffer.from(frame).toString('base64') } });
  }
  return { emit, monitor };
}

test('the browser acceptance monitor passes the launched node frames to the catalog verifier', async () => {
  const { monitor } = await exercise();
  let verified = false;
  monitor.verify((sent, received) => {
    assert.deepEqual(sent, [Buffer.from([8, 1])]);
    assert.deepEqual(received, [Buffer.from([9, 2])]);
    verified = true;
  });
  assert.ok(verified);
});

test('the browser acceptance monitor rejects HTTP and an alternate WebSocket', async () => {
  const { emit, monitor } = await exercise();
  emit('requestWillBeSent', { request: { method: 'GET', url: 'http://127.0.0.1:5173/api/gyld/config' } });
  assert.throws(() => monitor.verify(assert.fail), /issued browser HTTP/);

  const { monitor: wrongNode } = await exercise('ws://127.0.0.1:5173/');
  assert.throws(() => wrongNode.verify(assert.fail), /terminate at the launched Glade node/);

  const { monitor: extra, emit: extraEmit } = await exercise();
  extraEmit('webSocketCreated', { requestId: 'watch', url: node });
  assert.throws(() => extra.verify(assert.fail), /exactly one WebSocket/);
});
