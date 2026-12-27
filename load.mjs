// Usage: node load.mjs [url]
import WebSocket from 'ws';
const url = (process.argv[2] ?? 'http://localhost:3000').replace('http', 'ws');
const seen = new Map();
const socks = Array.from({ length: 50 }, () => {
  const ws = new WebSocket(url + '/ws?matchId=demo'), got = [];
  seen.set(ws, got);
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') got.push([m.seq, Date.now()]); });
  return ws;
});
setTimeout(() => {
  const all = [...seen.values()], times = new Map();
  for (const g of all) for (const [s, t] of g) times.set(s, [...(times.get(s) ?? []), t]);
  const full = [...times.values()].filter(t => t.length === 50);
  console.log({ balls: times.size, reachedAll50: full.length, worstSpreadMs: Math.max(...full.map(t => Math.max(...t) - Math.min(...t))) });
  socks.forEach(s => s.close());
}, 30000);
