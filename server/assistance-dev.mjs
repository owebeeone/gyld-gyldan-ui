import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const CONFIG = '/__assistance/config';
const ROUTE = '/__assistance/route';
const SOCKET = '/__assistance/socket';
const MAX_BODY = 4096;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;
const NODE = /^ws:\/\/127\.0\.0\.1:([0-9]{1,5})$/;

function localRequest(req) {
  const { host, origin, 'sec-fetch-site': fetchSite } = req.headers;
  if (!LOOPBACK.has(req.socket.remoteAddress) || typeof host !== 'string' || !HOST.test(host)) {
    return false;
  }
  const scheme = req.socket.encrypted ? 'https' : 'http';
  return (origin === undefined || origin === `${scheme}://${host}`) &&
    (fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none');
}

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function browserSocket(req) {
  const scheme = req.socket.encrypted ? 'wss' : 'ws';
  return `${scheme}://${req.headers.host}${SOCKET}`;
}

function inside(root, target) {
  const path = relative(root, target);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

function privateConfig(filename, statics) {
  if (!isAbsolute(filename)) {
    throw new Error('GYLD_UI_ASSISTANCE_CONFIG must name an absolute path');
  }
  const actual = realpathSync(filename);
  for (const path of statics.filter(Boolean)) {
    const paths = [resolve(path)];
    try {
      paths.push(realpathSync(path));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    if (paths.some(root => inside(root, resolve(filename)) || inside(root, actual))) {
      throw new Error('Keep the Assistance configuration outside the viewer and its served dependencies');
    }
  }
  return actual;
}

function readConfig(filename, gyldNode) {
  const config = JSON.parse(readFileSync(filename, 'utf8'));
  const port = NODE.exec(config.nodeUrl)?.[1];
  const prefix = `assist-${config.namespace}`;
  const gyldPort = NODE.exec(gyldNode)?.[1];
  if (!port || Number(port) < 1 || Number(port) > 65535 || Number(port) === Number(gyldPort) ||
      typeof config.namespace !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(config.namespace) ||
      config.directoryShare !== `${prefix}-directory` || !Array.isArray(config.routes) ||
      config.routes.length < 1 || config.routes.length > 4096 ||
      !config.routes.every((share, index) => share === `${prefix}-${index}`) ||
      (config.grantDurationMs !== undefined &&
        (!Number.isSafeInteger(config.grantDurationMs) || config.grantDurationMs <= 0))) {
    throw new Error('Use a separately provisioned loopback Glade Assistance node');
  }
  return config;
}

async function allocateRoute(req, res, allocate, config, allocations) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    send(res, 415, { error: 'Send JSON to allocate an Assistance route' });
    return;
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_BODY) {
        res.setHeader('connection', 'close');
        send(res, 413, { error: 'Assistance request is too large' });
        return;
      }
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Object.keys(input).length !== 1 ||
        typeof input.generation !== 'string' || input.generation.length < 1 || input.generation.length > 128) {
      send(res, 400, { error: 'Invalid Assistance document generation' });
      return;
    }
    const route = await allocate(config, allocations, input.generation);
    send(res, 200, { ...route, nodeUrl: browserSocket(req) });
  } catch (error) {
    if (error instanceof SyntaxError) {
      send(res, 400, { error: 'Invalid Assistance JSON' });
    } else if (error instanceof Error && error.message.includes('capacity exhausted')) {
      send(res, 409, { error: 'Assistance route capacity exhausted. Restart the debug runtime.' });
    } else {
      send(res, 503, { error: 'Assistance route unavailable' });
    }
  }
}

export function assistanceDev(env, workspace) {
  const filename = env.GYLD_UI_ASSISTANCE_CONFIG;
  if (filename === undefined) {
    return undefined;
  }
  let runtime;
  return {
    name: 'gyld-assistance-dev',
    apply: 'serve',
    config(userConfig) {
      const root = resolve(userConfig.root ?? '.');
      const publicDir = userConfig.publicDir === false ? undefined : resolve(root, userConfig.publicDir ?? 'public');
      const configPath = privateConfig(filename, [root, publicDir, ...(userConfig.server?.fs?.allow ?? [])]);
      const config = readConfig(configPath, env.GYLD_UI_GLADE_NODE);
      runtime = { config, allocations: resolve(dirname(configPath), 'allocations') };
      return {
        resolve: {
          alias: {
            '@gyld-assistance/client': resolve(workspace, 'glade/client-ts/src/client.ts'),
            '@gyld-assistance/loader': resolve(workspace, 'glade/client-ts/src/taut/schema.ts'),
            '@gyld-assistance/schema': resolve(workspace, 'taut/corpus/glade.ir.json'),
          },
        },
        server: {
          proxy: {
            [`^${SOCKET}$`]: {
              target: config.nodeUrl,
              ws: true,
              rewrite: () => '/',
              bypass(req, res) {
                if (res || req.method !== 'GET' || !localRequest(req)) {
                  return false;
                }
              },
            },
          },
        },
      };
    },
    async configureServer(server) {
      const { config, allocations } = runtime;
      const allocatePath = resolve(workspace, 'glial-assistance-mcp/src/allocate.ts');
      const { allocate } = await import(pathToFileURL(allocatePath).href);
      server.middlewares.use((req, res, next) => {
        if (req.url !== CONFIG && req.url !== ROUTE) {
          next();
          return;
        }
        if (!localRequest(req)) {
          send(res, 403, { error: 'Use Assistance on the local viewer origin' });
          return;
        }
        const method = req.url === CONFIG ? 'GET' : 'POST';
        if (req.method !== method) {
          res.setHeader('allow', method);
          send(res, 405, { error: 'Unsupported Assistance request' });
          return;
        }
        if (req.url === CONFIG) {
          const { namespace, directoryShare, grantDurationMs } = config;
          send(res, 200, { namespace, directoryShare, grantDurationMs, nodeUrl: browserSocket(req) });
        } else {
          void allocateRoute(req, res, allocate, config, allocations);
        }
      });
    },
  };
}
