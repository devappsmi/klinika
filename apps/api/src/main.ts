import 'reflect-metadata';
import { getEnv } from './config/env.js';
import { createApp } from './create-app.js';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const { app } = await createApp();
  await app.listen({ port: env.API_PORT, host: env.API_HOST });
  // eslint-disable-next-line no-console
  console.log(`ucms-api listening on http://${env.API_HOST}:${env.API_PORT}  (env=${env.NODE_ENV})`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
