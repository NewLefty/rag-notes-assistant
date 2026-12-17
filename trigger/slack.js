import { logger, webhook, webhooks } from '@trigger.dev/sdk';
import { webhookSource } from '@trigger.dev/slack';
import { SLACK_FILTER, handleSlackEvent, productionDeps } from '../src/slack.js';

// Hosted by Trigger.dev: it checks Slack's signature (HMAC over the raw body, 5 minute timestamp
// window), answers Slack's URL check, acknowledges every delivery at once and drops Slack's retries by
// event_id. Button clicks arrive on the same URL.
export const slackEndpoint = webhooks.endpoint.define({
  id: 'slack',
  source: webhookSource(),
  description: 'Notes assistant Slack app (portfolio demo, one test workspace)',
});

const MAX_ATTEMPTS = 2;

export const answerSlackMessage = webhook({
  id: 'answer-slack-message',
  endpoint: slackEndpoint,
  filter: SLACK_FILTER,
  retry: { maxAttempts: MAX_ATTEMPTS },
  maxDuration: 120,
  onEvent: async ({ event, ctx }) => {
    // Development doesn't retry (trigger.config.mjs), so its first attempt is also its last.
    const lastAttempt = ctx.environment.type === 'DEVELOPMENT' || ctx.attempt.number >= MAX_ATTEMPTS;
    const out = await handleSlackEvent(event, { ...productionDeps(), lastAttempt });
    logger.info('Slack event handled', out);
    return out;
  },
});
