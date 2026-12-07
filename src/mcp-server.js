#!/usr/bin/env node
// MCP server: lets Claude (Claude Code, Claude Desktop, or any MCP client) ask questions of the notes.
// Read-only: it searches the index and never changes the notes.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DEFAULT_INDEX, DEFAULT_MODE } from './config.js';
import { askNotes, toMarkdown } from './ask.js';

const server = new McpServer({ name: 'notes-assistant', version: '0.1.0' });

server.registerTool(
  'ask_notes',
  {
    title: 'Ask my notes',
    description:
      "Answers a question from Donald's marketing knowledge notes (Google Ads, GA4 and Google Tag Manager tracking, Meta ads and Conversions API, Airtable, and local AI visibility). Returns a short answer with the note and heading each fact came from and a quote from it, or \"Not in my notes\" when the notes don't cover the question. Use it for questions about these platforms instead of answering from memory. Takes 2 to 6 seconds and costs a fraction of a cent.",
    inputSchema: {
      question: z.string().min(3).max(1000).describe('The question, in plain English'),
    },
  },
  async ({ question }) => {
    try {
      const result = await askNotes(question, { indexName: DEFAULT_INDEX, mode: DEFAULT_MODE, source: 'mcp' });
      return {
        content: [
          { type: 'text', text: toMarkdown(result) },
          {
            type: 'text',
            text:
              'Details JSON:\n' +
              JSON.stringify(
                {
                  status: result.status,
                  citations: result.citations,
                  retrieved: result.retrieved,
                  cost_usd: result.cost_usd,
                  latency_ms: result.latency_ms,
                  log_id: result.log_id,
                },
                null,
                2,
              ),
          },
        ],
      };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `ask_notes failed: ${err.message}` }] };
    }
  },
);

await server.connect(new StdioServerTransport());
