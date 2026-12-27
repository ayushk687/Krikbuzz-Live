import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { fileURLToPath } from 'node:url';
import * as game from './game.js';
import { llm, moderate, commentate, safeLine } from './ai.js';

export async function start({ port = process.env.PORT || 3000, interval = 2500 } = {}) {
  const env = process.env;
  if (env.NODE_ENV === 'production' && (!env.JWT_SECRET || !env.DATABASE_URL)) throw new Error('Set JWT_SECRET and DATABASE_URL');
  const secret = env.JWT_SECRET || 'dev-only-secret';
  let db;
  if (env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    db = new pg.Pool({ connectionString: env.DATABASE_URL, ssl: env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false } });
    db.on('error', e => console.error(e.message));
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite(env.DATA_DIR ?? './data');
  }
  const q = async (sql, args = []) => (await db.query(sql, args)).rows;
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan')`,
    `CREATE TABLE IF NOT EXISTS balls(match_id TEXT, seq INT, innings INT, data JSONB NOT NULL, PRIMARY KEY(match_id, seq))`,
    `CREATE TABLE IF NOT EXISTS predictions(user_id INT REFERENCES users, match_id TEXT, innings INT, over_no INT, bucket TEXT, points INT, UNIQUE(user_id, match_id, innings, over_no))`,
    `CREATE TABLE IF NOT EXISTS chat(id SERIAL PRIMARY KEY, match_id TEXT, user_id INT REFERENCES users, name TEXT, text TEXT, at TIMESTAMPTZ DEFAULT now())`
  ]) await q(sql);
  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) await q(
    `INSERT INTO users(email,name,hash,role) VALUES($1,'Admin',$2,'admin') ON CONFLICT(email) DO UPDATE SET role='admin', hash=$2`,
    [env.ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(env.ADMIN_PASSWORD, 10)]);

  let last = (await q(`SELECT data FROM balls WHERE match_id='demo' ORDER BY seq DESC LIMIT 1`))[0]?.data ?? null;
  // The newest over that has started. Predictions are allowed only for the one after it.
  let started = last ? { innings: last.innings, over: last.over } : { innings: 1, over: 0 };
  const nextOver = () => last && (last.legalBalls >= 120 || last.wickets >= 10)
    ? { innings: last.innings + 1, over: 1 } : { innings: started.innings, over: started.over + 1 };

  const app = express();
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  const clients = new Set();
  const broadcast = (msg) => {
    const text = JSON.stringify(msg);
    for (const c of clients) {
      if (c.matchId !== 'demo') continue;
      if (c.queue) c.queue.push(msg);
      else if (c.ws.bufferedAmount > 1e6) c.ws.terminate(); // slow client reconnects and replays
      else c.ws.send(text);
    }
  };
  const ballsAfter = async (matchId, seq) =>
    (await q(`SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq`, [matchId, seq])).map(r => r.data);

  wss.on('connection', async (ws, req) => {
    const p = new URL(req.url, 'http://x').searchParams;
    const since = p.has('since') ? Number(p.get('since')) : null;
    const c = { ws, matchId: p.get('matchId'), queue: since === null ? null : [] };
    clients.add(c);
    ws.on('close', () => clients.delete(c));
    ws.on('error', () => ws.terminate());
    if (!c.queue) return;
    try {
      // Live messages queue while history loads, then flush without duplicates.
      const missed = await ballsAfter(c.matchId, Number.isInteger(since) ? since : 0);
      let sent = since;
      for (const b of missed) { ws.send(JSON.stringify(b)); sent = b.seq; }
      for (const m of c.queue) if (m.type !== 'ball' || m.seq > sent) ws.send(JSON.stringify(m));
      c.queue = null;
    } catch (e) { console.error(e.message); ws.close(1011); }
  });

  let chain = Promise.resolve();
  async function bowlOne() {
    const ball = game.nextBall(last, game.randomOutcome());
    ball.seq = (last?.seq ?? 0) + 1;
    ball.matchId = 'demo';
    started = { innings: ball.innings, over: ball.over }; // lock before any await
    await q(`INSERT INTO balls VALUES('demo',$1,$2,$3)`, [ball.seq, ball.innings, JSON.stringify(ball)]);
    last = ball;
    broadcast(ball);
    if (ball.overEnd) {
      const actual = game.bucketOf(ball.overRuns);
      for (const pick of game.BUCKETS) await q(
        `UPDATE predictions SET points=$1 WHERE match_id='demo' AND innings=$2 AND over_no=$3 AND bucket=$4 AND points IS NULL`,
        [game.pointsFor(pick, actual), ball.innings, ball.over, pick]);
      broadcast({ type: 'leaderboard' });
      if (ball.legalBalls >= 120 || ball.wickets >= 10)
        summary().then(s => s && broadcast({ type: 'summary', ...s })).catch(e => console.error(e.message));
      await q(`DELETE FROM balls WHERE match_id='demo' AND seq<$1`, [ball.seq - 20000]); // stay within free-tier storage
    }
    commentate(ball).then(async text => { // never blocks the feed
      if (!text) return;
      ball.commentary = text;
      await q(`UPDATE balls SET data=$1 WHERE match_id='demo' AND seq=$2`, [JSON.stringify(ball), ball.seq]);
      broadcast({ type: 'commentary', seq: ball.seq, text });
    }).catch(e => console.error(e.message));
    return ball;
  }
  const summaries = new Map();
  async function summary() {
    if (!last) return null;
    const done = last.legalBalls >= 120 || last.wickets >= 10 ? last.innings : last.innings - 1;
    if (summaries.has(done)) return summaries.get(done);
    const balls = (await q(`SELECT data FROM balls WHERE match_id='demo' AND innings=$1 ORDER BY seq`, [done])).map(r => r.data);
    if (!balls.length) return null;
    const end = balls.at(-1);
    const line = await llm('Write one short sentence summing up this cricket innings. Use only these facts. No numbers.',
      JSON.stringify({ team: end.battingTeam, allOut: end.wickets >= 10 }));
    const out = { innings: done, score: `${end.battingTeam} ${end.score}/${end.wickets} in ${end.overs} overs`,
      headline: safeLine(line) ? line : `${end.battingTeam} have finished their innings.`, highlights: game.highlights(balls) };
    summaries.set(done, out);
    return out;
  }
  const bowl = () => (chain = chain.catch(() => {}).then(bowlOne));

  const hits = new Map();
  const limited = (key, max, ms) => {
    const now = Date.now(), list = (hits.get(key) ?? []).filter(t => now - t < ms);
    const over = list.length >= max;
    if (!over) list.push(now);
    hits.set(key, list);
    return over;
  };
  const fail = (res, code, error) => res.status(code).json({ error });
  const auth = async (req, res, next) => {
    let id;
    try { id = jwt.verify((req.headers.authorization ?? '').replace(/^Bearer /, ''), secret, { algorithms: ['HS256'] }).id; }
    catch { return fail(res, 401, 'Log in to continue'); }
    req.user = (await q(`SELECT id,email,name,role FROM users WHERE id=$1`, [id]))[0];
    req.user ? next() : fail(res, 401, 'Log in to continue');
  };
  const session = u => ({ token: jwt.sign({ id: u.id }, secret, { expiresIn: '30d' }), user: { id: u.id, email: u.email, name: u.name, role: u.role } });
  const str = (v, max) => typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null;

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/signup', async (req, res) => {
    const email = str(req.body?.email, 200)?.toLowerCase(), name = str(req.body?.name, 40), password = req.body?.password;
    if (!email?.includes('@') || !name || typeof password !== 'string' || password.length < 6 || password.length > 72)
      return fail(res, 400, 'Enter a name, a valid email and a password of 6 to 72 characters');
    const [u] = await q(`INSERT INTO users(email,name,hash) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING *`,
      [email, name, await bcrypt.hash(password, 10)]);
    u ? res.status(201).json(session(u)) : fail(res, 409, 'That email already has an account');
  });
  app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body?.email ?? '').toLowerCase();
    if (limited('login:' + email, 10, 60000)) return fail(res, 429, 'Too many attempts. Wait a minute');
    const [u] = await q(`SELECT * FROM users WHERE email=$1`, [email]);
    u && await bcrypt.compare(String(req.body?.password ?? ''), u.hash) ? res.json(session(u)) : fail(res, 401, 'Wrong email or password');
  });
  app.get('/api/matches', (req, res) => res.json({ matches: [{ id: 'demo', title: game.TEAMS.map(t => t.name).join(' vs '),
    status: 'live', seq: last?.seq ?? 0, innings: last?.innings ?? 1, nextOver: nextOver() }] }));
  app.param('id', (req, res, next, id) => id === 'demo' ? next() : fail(res, 404, 'Match not found'));
  app.get('/api/matches/:id/summary', async (req, res) => res.json({ summary: await summary() }));
  app.get('/api/matches/:id/balls', async (req, res) => {
    const since = Number(req.query.since ?? 0);
    if (!Number.isInteger(since)) return fail(res, 400, 'since must be an integer');
    res.json({ balls: await ballsAfter('demo', since) });
  });
  app.post('/api/matches/:id/predictions', auth, async (req, res) => {
    const { innings, over, bucket } = req.body ?? {};
    if (!game.BUCKETS.includes(bucket) || !Number.isInteger(innings) || !Number.isInteger(over))
      return fail(res, 400, 'Send innings, over and bucket (0-5, 6-10 or 11+)');
    const open = nextOver();
    if (innings !== open.innings || over !== open.over)
      return fail(res, 409, `Locked. Predictions are open for innings ${open.innings}, over ${open.over}`);
    const rows = await q(`INSERT INTO predictions(user_id,match_id,innings,over_no,bucket) VALUES($1,'demo',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING bucket`,
      [req.user.id, innings, over, bucket]);
    rows.length ? res.status(201).json({ innings, over, bucket }) : fail(res, 409, 'You already predicted this over');
  });
  app.get('/api/matches/:id/leaderboard', async (req, res) => res.json({ leaderboard: await q(
    `SELECT u.id AS "userId", u.name, COALESCE(SUM(p.points),0)::int AS points FROM predictions p JOIN users u ON u.id=p.user_id
     WHERE p.match_id='demo' GROUP BY u.id, u.name ORDER BY points DESC, u.id LIMIT 20`) }));
  app.get('/api/matches/:id/chat', async (req, res) => res.json({ messages:
    (await q(`SELECT id,name,text FROM chat WHERE match_id='demo' ORDER BY id DESC LIMIT 50`)).reverse() }));
  app.post('/api/matches/:id/chat', auth, async (req, res) => {
    const text = str(req.body?.text, 300);
    if (!text) return fail(res, 400, 'Write 1 to 300 characters');
    if (limited('chat:' + req.user.id, 5, 10000)) return fail(res, 429, 'Slow down: 5 messages per 10 seconds');
    if (!await moderate(text)) return fail(res, 422, 'Message blocked as abusive');
    const [m] = await q(`INSERT INTO chat(match_id,user_id,name,text) VALUES('demo',$1,$2,$3) RETURNING id,name,text`, [req.user.id, req.user.name, text]);
    broadcast({ type: 'chat', ...m });
    res.status(201).json(m);
  });
  app.post('/api/matches/:id/ask', auth, async (req, res) => {
    const question = str(req.body?.question, 200);
    if (!question) return fail(res, 400, 'Ask a question of up to 200 characters');
    if (limited('ask:' + req.user.id, 10, 60000)) return fail(res, 429, 'Too many questions. Wait a minute');
    const balls = last ? (await q(`SELECT data FROM balls WHERE match_id='demo' AND innings=$1 ORDER BY seq`, [last.innings])).map(r => r.data) : [];
    let out = game.answer(question, balls);
    if (out.startsWith("I can't")) { // model may only reword into a supported question; code still computes the answer
      const re = await llm('Rewrite the cricket question as exactly one of: "what is the score", "what is the run rate", "who is the top scorer", "who is the top wicket taker", "how many fours", "how many sixes". If none means the same thing, reply NONE.', question);
      if (re && !re.includes('NONE')) out = game.answer(re, balls);
    }
    res.json({ answer: out });
  });
  app.post('/api/matches/:id/simulate', auth, async (req, res) =>
    req.user.role === 'admin' ? res.json({ ball: await bowl() }) : fail(res, 403, 'Admins only'));
  app.use((err, req, res, next) => {
    if (!err.status) console.error(err);
    fail(res, err.status ?? 500, err.status ? 'Bad request' : 'Something went wrong');
  });

  if (!last) await bowl();
  const timer = interval && setInterval(() => bowl().catch(e => console.error(e.message)), interval);
  const beat = setInterval(() => { for (const c of clients) c.ws.readyState === 1 && c.ws.ping(); }, 25000);
  await new Promise(r => server.listen(port, r));
  return { url: `http://localhost:${server.address().port}`, async stop() {
    clearInterval(timer); clearInterval(beat);
    await chain.catch(() => {});
    for (const c of clients) c.ws.terminate();
    await new Promise(r => server.close(r));
    await (db.end?.() ?? db.close());
  } };
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  start().then(s => console.log('Krikbuzz Live on', s.url));
