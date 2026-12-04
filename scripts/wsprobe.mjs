import WebSocket from 'ws';
const ws = new WebSocket('ws://localhost:8080/ws');
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'controller' })));
let n = 0;
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.type === 'displays' || m.type === 'welcome' || m.type === 'state') {
    const st = m.state;
    console.log(m.type, st ? `v${st.version} playing=${st.playing} pos=${st.anchorPositionMs.toFixed(0)}` : '', m.displays ? m.displays.map(x => `${x.clientId}:${x.report?.status}:drift=${x.driftMs?.toFixed(0)}:sim=${x.sim.enabled}`).join(' ') : `exp=${m.expectedPositionMs?.toFixed(0)}`);
  }
  if (++n > 40) process.exit(0);
});
