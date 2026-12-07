import { PRICES } from './config.js';

// Dollar cost of one Claude call from its usage block. Cache reads and writes are counted as plain input,
// which over-states cost slightly if caching is ever turned on (it is not used here).
export function claudeCost(model, usage) {
  const p = PRICES[model];
  if (!p) throw new Error(`No price for ${model}`);
  const input = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  const long = p.longAbove && input > p.longAbove;
  const inRate = long ? p.inputLong : p.input;
  const outRate = long ? p.outputLong : p.output;
  return (input * inRate + (usage.output_tokens || 0) * outRate) / 1_000_000;
}

export function embedCost(model, tokens) {
  const p = PRICES[model];
  if (!p) throw new Error(`No price for ${model}`);
  return (tokens * p.input) / 1_000_000;
}

export const round6 = (n) => Math.round(n * 1e6) / 1e6;
