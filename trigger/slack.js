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

export const answerSlackMessage = webhook({
  id: 'answer-slack-message',
  endpoint: slackEndpoint,
  filter: SLACK_FILTER,
  retry: { maxAttempts: 2 },
  maxDuration: 120,
  onEvent: async ({ event }) => {
    const out = await handleSlackEvent(event, productionDeps());
    logger.info('Slack event handled', out);
    return out;
  },
});
