import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import { validateEvent } from './validation/validator.js';
import { SessionManager, enqueueEvent } from './session/sequencer.js';
import { processEvent } from './engine/pipeline.js';

export function buildApp() {
  const fastify = Fastify({
    logger: false,
    bodyLimit: 262144, // 256 KB strict body limit
    onProtoPoisoning: 'remove',
    onConstructorPoisoning: 'remove',
  });

  fastify.register(helmet, {
    contentSecurityPolicy: false,
  });

  const sessionManager = new SessionManager();

  // Custom JSON parser so malformed JSON always returns 400 {"error":"MALFORMED_JSON"}
  fastify.removeContentTypeParser('application/json');
  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    try {
      const parsed = JSON.parse(body);
      done(null, parsed);
    } catch {
      const err = new Error('MALFORMED_JSON');
      err.statusCode = 400;
      err.code = 'MALFORMED_JSON';
      done(err);
    }
  });

  // Fallback for missing/other content-types sent to /decide
  fastify.addContentTypeParser('*', { parseAs: 'string' }, (req, body, done) => {
    try {
      const parsed = JSON.parse(body);
      done(null, parsed);
    } catch {
      const err = new Error('MALFORMED_JSON');
      err.statusCode = 400;
      err.code = 'MALFORMED_JSON';
      done(err);
    }
  });

  fastify.setErrorHandler((err, req, reply) => {
    if (err.code === 'MALFORMED_JSON' || err instanceof SyntaxError) {
      return reply.code(400).send({ error: 'MALFORMED_JSON' });
    }
    if (err.statusCode === 413) {
      return reply.code(400).send({ error: 'INVALID_FIELD' });
    }
    return reply.code(500).send({ error: 'INTERNAL_ERROR' });
  });

  fastify.get('/health', async () => {
    return { status: 'ok' };
  });

  fastify.post('/decide', async (req, reply) => {
    const event = req.body;

    // 1. Validate before touching any session state or seq
    const validation = validateEvent(event, sessionManager);
    if (!validation.ok) {
      return reply.code(validation.status).send({ error: validation.error });
    }

    // 2. Locate or create session (SESSION_START creates it)
    const session =
      event.type === 'SESSION_START'
        ? sessionManager.getOrCreateForStart(event)
        : sessionManager.get(event.session_id);

    // 3. Enqueue into per-session sequencer (handles OOO, duplicates, 409s)
    const result = await enqueueEvent(session, event, processEvent);
    return reply.code(result.status).send(result.body);
  });

  fastify.decorate('sessionManager', sessionManager);
  return fastify;
}

// Start server when executed directly
const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href.toLowerCase() === import.meta.url.toLowerCase();

if (isMain || process.env.START_SERVER === 'true') {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const app = buildApp();
  app
    .listen({ port, host })
    .then(() => {
      console.log(`Night Watch listening on http://localhost:${port} (bound to ${host}:${port})`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

