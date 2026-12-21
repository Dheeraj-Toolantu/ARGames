// Development-only stand-in for the Firebase backend of Nearby Players, used to
// test the feature offline (npm run nearby-relay, then in a dev build set
// localStorage gy.nearbyRelay = "ws://127.0.0.1:9100").
import { WebSocketServer } from 'ws';

const port = Number(process.env.PORT || 9100);
const wss = new WebSocketServer({ host: '127.0.0.1', port });
/** socket -> { id, me (with .cell) | null, watch: string[] } */
const clients = new Map();

const push = () => {
  for (const [ws, c] of clients) {
    const list = [...clients.values()].filter((o) => o.me && c.watch.includes(o.me.cell)).map((o) => o.me);
    ws.send(JSON.stringify({ op: 'presence', list }));
  }
};

wss.on('connection', (ws) => {
  clients.set(ws, { id: null, me: null, watch: [] });
  ws.on('message', (raw) => {
    let d;
    try {
      d = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (d.op === 'presence') {
      clients.set(ws, { id: d.id, me: d.me, watch: d.watch ?? [] });
      push();
    } else if (d.op === 'send') {
      for (const [other, c] of clients) if (c.id === d.msg?.to) other.send(JSON.stringify({ op: 'msg', msg: d.msg }));
    }
  });
  ws.on('close', () => {
    clients.delete(ws);
    push();
  });
});
console.log(`Nearby relay on ws://127.0.0.1:${port}`);
