// Development-only stand-in for Supabase Realtime presence + broadcast, used to
// test Nearby Players locally (npm run nearby-relay, then set localStorage
// gy.nearbyRelay = "ws://localhost:9100" in a dev build).
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT || 9100);
const wss = new WebSocketServer({ host: '127.0.0.1', port });
/** channel -> Map<socket, { id, me }> */
const channels = new Map();

const presence = (ch) => {
  const members = channels.get(ch);
  if (!members) return;
  const list = [...members.values()].map((m) => m.me);
  for (const ws of members.keys()) ws.send(JSON.stringify({ op: 'presence', ch, list }));
};

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let d;
    try {
      d = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (d.op === 'join' || d.op === 'update') {
      if (!channels.has(d.ch)) channels.set(d.ch, new Map());
      channels.get(d.ch).set(ws, { id: d.id, me: d.me });
      presence(d.ch);
    } else if (d.op === 'leave') {
      channels.get(d.ch)?.delete(ws);
      presence(d.ch);
    } else if (d.op === 'send') {
      for (const other of channels.get(d.ch)?.keys() ?? []) if (other !== ws) other.send(JSON.stringify({ op: 'msg', ch: d.ch, msg: d.msg }));
    }
  });
  ws.on('close', () => {
    for (const [ch, members] of channels) if (members.delete(ws)) presence(ch);
  });
});
console.log(`Nearby relay on ws://127.0.0.1:${port}`);
