import { createServer } from 'node:http';
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from './app';
import { connectDatabase } from './db/sqlite';
import { enforceRequestRateLimits } from './middleware/request-rate-limit';

const app = createApp();
const server = createServer(app);
server.listen(3000);

const handleRequest = httpServerHandler({ port: 3000 });
const forwardRequest = handleRequest.fetch;
if (!forwardRequest) {
  throw new Error('Cloudflare Node HTTP handler did not provide a fetch handler.');
}

type WorkerEnv = Env & { RESEND_API_KEY: string };

export default {
  async fetch(
    request: Request<unknown, IncomingRequestCfProperties>,
    env: WorkerEnv,
    context: ExecutionContext,
  ): Promise<Response> {
    const limited = await enforceRequestRateLimits(request, env);
    if (limited) {
      return limited;
    }

    await connectDatabase(env.DB);
    app.locals.resendApiKey = env.RESEND_API_KEY;
    app.locals.resetUrl = env.RESET_URL;
    app.locals.emailFrom = env.EMAIL_FROM;
    app.locals.emailFromName = env.EMAIL_FROM_NAME;
    app.locals.communityImages = env.COMMUNITY_IMAGES;
    return forwardRequest(request, env, context);
  },
} satisfies ExportedHandler<WorkerEnv>;