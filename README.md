# Krikbuzz Live
Real-time cricket match centre: live score, ball-by-ball feed, over predictions, leaderboard, moderated chat and "Ask the match".

## Run
    npm install
    npm start      # http://localhost:3000 (embedded PGlite if DATABASE_URL is empty)
    npm test
Variables are listed in `.env.example`. Set them in the shell or host dashboard. Without LLM settings, template commentary and word-list moderation are used.

## Deploy
Render web service (build `npm install`, start `npm start`) with a Supabase Postgres `DATABASE_URL` (session pooler string, no `sslmode` parameter) and `NODE_ENV=production`. Run one instance.

## API
The contract endpoints, plus `GET /api/matches/demo/chat`. WebSocket: `/ws?matchId=demo&since=<seq>`; message types `ball`, `commentary`, `chat`, `leaderboard`.

## Scoring choices
10 points for the exact bucket, 3 for a neighbouring bucket. An over cut short by the end of an innings is scored on the runs made.

## Not built
Redis scaling and push notifications.

## Extras
Innings summary with 3 highlights (`GET /api/matches/demo/summary`), installable PWA with an offline scorecard, and voice questions in browsers with speech recognition.

## Load test
`node load.mjs <url>` connects 50 clients. A local run delivered all 12 balls to all 50, at most 3 ms apart.
