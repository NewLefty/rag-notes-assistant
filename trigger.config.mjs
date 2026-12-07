import { defineConfig } from '@trigger.dev/sdk';

export default defineConfig({
  project: 'proj_REPLACE_WITH_YOUR_PROJECT_REF',
  runtime: 'node-24',
  dirs: ['./trigger'],
  maxDuration: 120,
  retries: { enabledInDev: false, default: { maxAttempts: 2 } },
});
