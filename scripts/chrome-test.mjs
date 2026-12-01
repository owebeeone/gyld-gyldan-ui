import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function withChrome(chrome, scratch, exercise) {
  const profile = await mkdtemp(scratch);
  const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--disable-default-apps',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', 'about:blank',
  ], { stdio: 'ignore' });
  const stopped = new Promise((resolve) => {
    browser.once('close', resolve);
  });
  let launchError;
  browser.on('error', (error) => { launchError = error; });
  let page;
  try {
    page = await attach(profile, () => launchError);
    return await exercise(page);
  } finally {
    page?.close();
    browser.kill();
    const exited = await Promise.race([stopped.then(() => true), pause(5_000, false, { ref: false })]);
    if (!exited) {
      browser.kill('SIGKILL');
      await stopped;
    }
  }
}

export async function waitFor(description, observe, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await observe();
    if (result) {
      return result;
    }
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function attach(profile, getLaunchError) {
  const port = await waitFor('Chrome DevTools', async () => {
    const launchError = getLaunchError();
    if (launchError) {
      throw launchError;
    }
    const name = join(profile, 'DevToolsActivePort');
    const discovery = await readFile(name, 'utf8').catch((error) => {
      // Windows reports EBUSY while Chrome is still writing the file.
      if (error.code !== 'ENOENT' && error.code !== 'EBUSY') {
        throw error;
      }
      return '';
    });
    return discovery.split('\n')[0];
  });
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5_000),
  }).then((response) => response.json());
  const target = targets.find(({ type }) => type === 'page');
  if (!target) {
    throw new Error('Chrome started without a page');
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const calls = new Map();
  const observers = new Map();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    const call = calls.get(reply.id);
    if (call) {
      calls.delete(reply.id);
      clearTimeout(call.timeout);
      if (reply.error) {
        call.reject(new Error(reply.error.message));
      } else {
        call.resolve(reply.result);
      }
    } else {
      observers.get(reply.method)?.(reply.params);
    }
  });
  return {
    close: () => socket.close(),
    observe(method, listener) {
      observers.set(method, listener);
    },
    send(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          calls.delete(id);
          reject(new Error(`Chrome did not answer ${method}`));
        }, 10_000);
        calls.set(id, { timeout, resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

export async function evaluatePage(page, expression) {
  const { result, exceptionDetails } = await page.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}
