import assert from 'node:assert/strict';

export async function observeDirectGlade(page, nodeUrl) {
  const expected = new URL(nodeUrl).href;
  const http = [];
  const sockets = new Map();
  page.observe('Network.requestWillBeSent', ({ request }) => {
    if (/^https?:/i.test(request.url)) {
      const url = new URL(request.url);
      http.push(`${request.method} ${url.origin}${url.pathname}`);
    }
  });
  page.observe('Network.webSocketCreated', ({ requestId, url }) => {
    sockets.set(requestId, { url, sent: [], received: [] });
  });
  page.observe('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
    const socket = sockets.get(requestId);
    if (socket) socket.status = response.status;
  });
  for (const [event, direction] of [['webSocketFrameSent', 'sent'], ['webSocketFrameReceived', 'received']]) {
    page.observe(`Network.${event}`, ({ requestId, response }) => {
      if (response.opcode === 2) sockets.get(requestId)?.[direction].push(Buffer.from(response.payloadData, 'base64'));
    });
  }
  await page.send('Network.enable');

  return {
    verify(verifyCatalogFrames) {
      assert.deepEqual(http, [], 'The viewer issued browser HTTP requests');
      const connections = [...sockets.values()];
      assert.equal(connections.length, 1, 'Expected exactly one WebSocket during the catalog exercise');
      const [socket] = connections;
      assert.equal(new URL(socket.url).href, expected, 'The WebSocket must terminate at the launched Glade node');
      assert.equal(socket.status, 101, 'The Glade upgrade did not complete');
      assert.ok(socket.sent.length && socket.received.length, 'The renderer did not exchange binary Glade frames');
      verifyCatalogFrames(socket.sent, socket.received);
    },
  };
}
