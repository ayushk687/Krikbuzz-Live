# Architecture
One Node process: Express API, `ws` hub and simulator (one ball per 2.5 s). Postgres holds users, balls, predictions and chat. `game.js` is pure cricket logic; `ai.js` wraps the LLM.

## Missed balls
Each ball has an increasing `seq`, saved before broadcast. A client reconnects with `since`. The hub queues live messages, sends stored balls after `since`, then flushes the queue, skipping duplicates. Slow sockets are dropped and replay on return.

## No invented stats
Answers are computed in code from the current innings' balls. The LLM may only reword an unrecognised question into a supported one, so it can misread intent but never supplies a figure. Commentary gets only bowler, batter and event; lines with digits or number words are rejected. This limits, but cannot fully prevent, other false claims in commentary.

## Predictions
Only the next unstarted over is accepted. The lock is set in memory before the first ball is saved. A unique constraint blocks double picks; scoring updates only unscored rows.

## At 100,000 fans
The first limit is the single process: socket memory and sending each message 100,000 times on one thread. The fix is several stateless hubs fed by Redis pub/sub, with the simulator as its own single writer. Next: refresh requests after every over (cache or push the leaderboard), reconnect storms replaying from the database (cache recent balls), and LLM rate limits on moderation.

## Limits
Rate limits and the prediction lock are in memory, so run one instance. A restart between overs keeps state, but an unscored over is only scored when it completes.

## Retention
The latest 20,000 balls (about 14 hours) are kept, so replay from an older `since` starts at the oldest stored ball.
