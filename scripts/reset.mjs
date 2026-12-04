// Put the server session back to "paused at 0" (useful between test runs).
import WebSocket from 'ws';
const ws = new WebSocket(process.env.WS_URL ?? 'ws://localhost:8080/ws');
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', role: 'controller' }));
  ws.send(JSON.stringify({ type: 'set_sim', target: 'all', sim: { enabled: false } }));
  ws.send(JSON.stringify({ type: 'command', id: 'reset-' + Math.random(), command: { type: 'select', videoId: 'bbb' } }));
});
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.type === 'welcome') {
    ws.send(JSON.stringify({ type: 'command', id: 'reset-' + Math.random(), command: { type: 'pause' } }));
    setTimeout(() => { console.log('reset ok'); ws.close(); process.exit(0); }, 300);
  }
});
