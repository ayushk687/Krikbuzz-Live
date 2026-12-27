import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { start } from './server.js';
import { nextBall, pointsFor, answer, highlights } from './game.js';
import { safeLine } from './ai.js';

test('overs count legal balls only', () => {
  let b = nextBall(null, 'wd');
  assert.equal(b.overs, '0.0'); assert.equal(b.score, 1);
  for (let i = 0; i < 6; i++) b = nextBall(b, '1');
  assert.equal(b.overs, '1.0'); assert.equal(b.overRuns, 7); assert.ok(b.overEnd);
});
test('ten wickets starts a new innings', () => {
  let b = null;
  for (let i = 0; i < 10; i++) b = nextBall(b, 'W');
  assert.equal(nextBall(b, '0').innings, 2);
});
test('scoring and grounding', () => {
  assert.deepEqual(['6-10', '0-5'].map(p => pointsFor(p, '6-10')), [10, 3]);
  const balls = [nextBall(null, '4')];
  assert.match(answer('who is the top scorer?', balls), /Arjun Rao: 4/);
  assert.match(answer('who will win?', balls), /can't answer/);
  assert.equal(safeLine('His 50th run!'), false);
});
test('innings highlights come from the balls', () => {
  const h = highlights([nextBall(null, '6')]);
  assert.equal(h.length, 3); assert.match(h[2], /over 1, 6 runs/);
});
test('API contract, roles, limits and replay', async () => {
  Object.assign(process.env, { DATA_DIR: 'memory://', ADMIN_EMAIL: 'a@x.in', ADMIN_PASSWORD: 'secret1', LLM_KEY: '', DATABASE_URL: '' });
  const s = await start({ port: 0, interval: 0 });
  const call = async (path, body, token) => {
    const r = await fetch(s.url + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
    return [r.status, await r.json()];
  };
  const m = '/api/matches/demo';
  assert.deepEqual((await call('/api/health'))[1], { status: 'ok' });
  const fan = (await call('/api/auth/signup', { email: 'f@x.in', password: 'secret1', name: 'Fan' }))[1].token;
  const admin = (await call('/api/auth/login', { email: 'a@x.in', password: 'secret1' }))[1].token;
  assert.equal((await call(m + '/simulate', {}, fan))[0], 403);
  const pick = { innings: 1, over: 2, bucket: '0-5' };
  assert.equal((await call(m + '/predictions', pick, fan))[0], 201);
  assert.equal((await call(m + '/predictions', pick, fan))[0], 409);
  assert.equal((await call(m + '/predictions', { ...pick, over: 1 }, fan))[0], 409);
  for (let i = 0; i < 20; i++) await call(m + '/simulate', {}, admin);
  const balls = (await call(m + '/balls?since=5'))[1].balls;
  assert.deepEqual(balls.map(b => b.seq), balls.map((_, i) => i + 6));
  const got = [];
  const ws = new WebSocket(s.url.replace('http', 'ws') + '/ws?matchId=demo&since=18');
  ws.on('message', d => got.push(JSON.parse(d)));
  await new Promise(r => ws.on('open', r));
  await call(m + '/simulate', {}, admin);
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(got.filter(x => x.type === 'ball').map(x => x.seq), [19, 20, 21, 22]);
  assert.equal((await call(m + '/chat', { text: 'you idiot' }, fan))[0], 422);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call(m + '/chat', { text: 'go' }, fan))[0]);
  assert.deepEqual(codes, [201, 201, 201, 201, 429]);
  ws.close(); await s.stop();
});
