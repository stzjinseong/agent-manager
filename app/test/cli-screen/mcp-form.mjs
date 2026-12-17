// 입력을 되묻는(elicitation) 도구 하나만 있는 MCP 서버 — real-test 용
import readline from 'node:readline';
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
let call = null;
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'formtest', version: '1.0.0' } } });
  else if (m.method === 'tools/list') send({ id: m.id, result: { tools: [{ name: 'ask_city', description: 'Asks the user for a city', inputSchema: { type: 'object', properties: {} } }] } });
  else if (m.method === 'tools/call') { call = m.id; send({ id: 'e1', method: 'elicitation/create', params: { mode: 'form', message: 'Which city?', requestedSchema: { type: 'object', properties: { city: { type: 'string', title: 'City' } }, required: ['city'] } } }); }
  else if (m.id === 'e1') send({ id: call, result: { content: [{ type: 'text', text: `answer: ${JSON.stringify(m.result || m.error)}` }] } });
  else if (m.id != null && m.method) send({ id: m.id, result: {} });
});
