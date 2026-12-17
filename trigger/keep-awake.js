import { logger, schedules } from '@trigger.dev/sdk';
import { pingDatabase } from '../src/store.js';

// Supabase pauses a free project after a week of low activity; "a few user requests to the database each
// day" is typically enough to avoid it (supabase.com/docs/guides/platform/free-project-pausing, read
// 2026-12-15). This makes 8 small reads a day. A failed run here means the database is unreachable.
export const keepDatabaseAwake = schedules.task({
  id: 'keep-database-awake',
  cron: { pattern: '17 */6 * * *', environments: ['PRODUCTION'] },
  maxDuration: 60,
  run: async () => {
    const out = await pingDatabase();
    logger.info('Database reachable', out);
    return out;
  },
});
