export const TEAMS = [
  { name: 'Mumbai Mavericks', players: ['Arjun Rao','Kabir Shah','Dev Patil','Rohan Iyer','Sameer Khan','Vikram Nair','Nikhil Joshi','Aman Gill','Farhan Ali','Yash More','Ishan Das'] },
  { name: 'Delhi Strikers', players: ['Ravi Kumar','Manav Sethi','Tarun Bose','Karan Malik','Zaid Sheikh','Pranav Kulkarni','Aditya Sen','Harsh Vora','Naveen Reddy','Gautam Pillai','Suresh Yadav'] }
];
export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketOf = runs => runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
export const pointsFor = (pick, actual) =>
  [10, 3, 0][Math.abs(BUCKETS.indexOf(pick) - BUCKETS.indexOf(actual))];

const OUTCOMES = [['0',34],['1',33],['2',8],['3',1],['4',11],['6',6],['W',4],['wd',2],['nb',1]];
export function randomOutcome(rand = Math.random) {
  let r = rand() * 100;
  return (OUTCOMES.find(([, w]) => (r -= w) < 0) ?? OUTCOMES[0])[0];
}

const inningsOver = b => b.legalBalls >= 120 || b.wickets >= 10;

// Pure: previous ball (or null) + outcome -> next ball. Each ball carries the full match state.
export function nextBall(prev, outcome) {
  const fresh = !prev || inningsOver(prev);
  const innings = fresh ? (prev ? prev.innings + 1 : 1) : prev.innings;
  const bat = TEAMS[(innings - 1) % 2], bowl = TEAMS[innings % 2];
  const s = fresh ? { runs: 0, wickets: 0, legalBalls: 0, striker: 0, nonStriker: 1, overRuns: 0 } : { ...prev.state };
  if (!fresh && s.legalBalls % 6 === 0 && prev.legal) s.overRuns = 0;
  const over = Math.floor(s.legalBalls / 6) + 1;
  const legal = outcome !== 'wd' && outcome !== 'nb';
  const wicket = outcome === 'W';
  const runs = legal ? (wicket ? 0 : Number(outcome)) : 1;
  const batter = bat.players[s.striker];
  const bowler = bowl.players[10 - ((over - 1) % 5)];
  s.runs += runs; s.overRuns += runs;
  if (legal) s.legalBalls++;
  if (wicket) { s.wickets++; s.striker = s.wickets + 1; }
  else if (legal && runs % 2) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  const overEnd = legal && s.legalBalls % 6 === 0;
  if (overEnd) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];
  const ball = { type: 'ball', innings, over, ballInOver: legal ? (s.legalBalls - 1) % 6 + 1 : s.legalBalls % 6 + 1,
    outcome, runs, batterRuns: legal ? runs : 0, legal, wicket, batter, bowler, battingTeam: bat.name,
    score: s.runs, wickets: s.wickets, legalBalls: s.legalBalls, overs: `${Math.floor(s.legalBalls / 6)}.${s.legalBalls % 6}`,
    runRate: s.legalBalls ? +(s.runs * 6 / s.legalBalls).toFixed(2) : 0, overRuns: s.overRuns, state: s };
  ball.overEnd = overEnd || inningsOver(ball);
  ball.commentary = template(ball);
  return ball;
}

export function template(b) {
  const what = b.wicket ? 'OUT' : !b.legal ? (b.outcome === 'wd' ? 'wide, one extra' : 'no ball, one extra')
    : b.runs === 0 ? 'no run' : b.runs === 4 ? 'FOUR' : b.runs === 6 ? 'SIX' : `${b.runs} run${b.runs > 1 ? 's' : ''}`;
  return `${b.bowler} to ${b.batter}: ${what}.`;
}

// Every number in an answer is computed here from stored balls. No model writes numbers.
export function answer(question, balls) {
  const q = question.toLowerCase();
  const no = "I can't answer that from this innings' data. Try the score, run rate, top scorer, top wicket taker, fours, sixes, or a player's name.";
  if (/will|predict|win|yesterday|last (match|innings|over)|previous|career|average|strike rate|powerplay|\bover \d/.test(q)) return no;
  if (!balls.length) return 'No balls have been bowled yet.';
  const last = balls.at(-1), bat = {}, bowl = {};
  for (const b of balls) {
    const p = bat[b.batter] ??= { runs: 0, balls: 0, fours: 0, sixes: 0 };
    p.runs += b.batterRuns; if (b.outcome !== 'wd') p.balls++;
    if (b.batterRuns === 4) p.fours++; if (b.batterRuns === 6) p.sixes++;
    bowl[b.bowler] = (bowl[b.bowler] ?? 0) + (b.wicket ? 1 : 0);
  }
  const names = [...new Set([...Object.keys(bat), ...Object.keys(bowl)])];
  const named = names.filter(n => n.toLowerCase().split(' ').some(part => new RegExp(`\\b${part}\\b`).test(q)));
  if (named.length === 1) {
    const n = named[0];
    if (/wicket|bowl/.test(q)) return `${n} has ${bowl[n] ?? 0} wicket(s) this innings.`;
    if (/four|six|boundar/.test(q)) return `${n} has ${bat[n]?.fours ?? 0} four(s) and ${bat[n]?.sixes ?? 0} six(es).`;
    if (/run|score|how (many|much)|doing/.test(q)) return bat[n] ? `${n} has ${bat[n].runs} run(s) from ${bat[n].balls} ball(s).` : `${n} has not batted this innings.`;
    return no;
  }
  if (/top|highest|most|best|leading/.test(q)) {
    const best = (obj, val) => { const max = Math.max(...Object.values(obj).map(val));
      return { max, who: Object.keys(obj).filter(k => val(obj[k]) === max).join(' and ') }; };
    if (/wicket|bowler/.test(q)) { const t = best(bowl, v => v); return t.max ? `${t.who}: ${t.max} wicket(s).` : 'No bowler has a wicket yet.'; }
    for (const [re, key] of [[/six/, 'sixes'], [/four/, 'fours'], [/scor|run|bat/, 'runs']])
      if (re.test(q)) { const t = best(bat, v => v[key]); return `${t.who}: ${t.max} ${key}.`; }
    return no;
  }
  if (/run rate/.test(q)) return `The run rate is ${last.runRate}.`;
  const total = k => Object.values(bat).reduce((a, p) => a + p[k], 0);
  if (/how many (fours|sixes)/.test(q)) { const k = q.includes('six') ? 'sixes' : 'fours'; return `${total(k)} ${k} this innings.`; }
  if (/wickets/.test(q)) return `${last.wickets} wicket(s) have fallen.`;
  if (/score|total|how many runs/.test(q)) return `${last.battingTeam} are ${last.score}/${last.wickets} after ${last.overs} overs.`;
  if (/overs/.test(q)) return `${last.overs} overs have been bowled.`;
  return no;
}

// Three highlights, all computed from the innings' stored balls.
export function highlights(balls) {
  const overs = {};
  for (const b of balls) overs[b.over] = (overs[b.over] ?? 0) + b.runs;
  const [over, runs] = Object.entries(overs).sort((a, b) => b[1] - a[1])[0];
  return [`Top score: ${answer('top scorer', balls)}`, `Best bowling: ${answer('top wicket taker', balls)}`, `Biggest over: over ${over}, ${runs} runs.`];
}
