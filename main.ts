// Pump.fun 6H Paper Sprint bot: tiered bundled-launch entries with pyramiding,
// partial take-profit plus trailing/stop/time exits, and guardrail pacing
// probes. The strategy lives in
// strategy.ts; the SDK shim is vendored byte for byte from the official kit.
// Paper money only; deterministic, no clock, no randomness, no network.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
