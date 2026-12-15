// Offline tests: a local HTTP server stands in for api.camly.ai; a small fake of n8n's execute
// context drives the nodes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Camly } = require('../dist/nodes/Camly/Camly.node.js');
const { CamlyTrigger, signatureIsValid } = require('../dist/nodes/CamlyTrigger/CamlyTrigger.node.js');

let server; let base; const seen = []; let reads = 0;
before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, idem: req.headers['idempotency-key'], body: body ? JSON.parse(body) : null });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/runs') return res.end(JSON.stringify({ id: 'run_1', object: 'run', result: { flagged: true, confidence: 0.9 } }));
      if (req.url.startsWith('/v1/incidents?')) return res.end(JSON.stringify({ object: 'list', data: [{ id: 'inc_1' }, { id: 'inc_2' }], has_more: false }));
      if (req.url === '/v1/incidents/inc_1/evidence') { res.setHeader('content-type', 'image/jpeg'); return res.end(Buffer.from([0xff, 0xd8, 0xff])); }
      if (req.url === '/v1/webhook-endpoints' && req.method === 'POST') return res.end(JSON.stringify({ id: 'whe_1', secret: 'whsec_test', url: JSON.parse(body).url }));
      if (req.url.startsWith('/v1/cameras') && req.method === 'GET') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'cam_1', tag: 'store-8841' }] }));
      if (req.url === '/v1/cameras/cam_1/lookback') { reads = 0; res.statusCode = 202; return res.end(JSON.stringify({ id: 'lbk_1', object: 'lookback', status: 'pending', results: JSON.parse(body).results })); }
      if (req.url === '/v1/lookbacks/lbk_1') {
        reads += 1;
        if (reads < 2) return res.end(JSON.stringify({ id: 'lbk_1', status: 'running' }));
        return res.end(JSON.stringify({ id: 'lbk_1', status: 'found', results: 'best', picture_url: `${base}/v1/lookbacks/lbk_1/matches/lm_1/picture`,
          matches: [{ id: 'lm_1', score: 1, picture_url: 'x' }, { id: 'lm_2', score: 0.5, picture_url: 'x' }, { id: 'lm_3', score: 0.5, picture_url: null }] }));
      }
      if (req.url === '/v1/lookbacks/lbk_first') return res.end(JSON.stringify({ id: 'lbk_first', status: 'found', results: 'first', picture_url: 'x' }));
      if (req.url === '/v1/lookbacks/lbk_none') return res.end(JSON.stringify({ id: 'lbk_none', status: 'not_found', reason: 'exhausted', picture_url: null }));
      if (/^\/v1\/lookbacks\/lbk_(1\/matches\/lm_[12]|first)\/picture$/.test(req.url)) { res.setHeader('content-type', 'image/jpeg'); return res.end(Buffer.from([0xff, 0xd8, 0xff])); }
      if (req.url === '/v1/chat') return res.end(JSON.stringify({ id: 'run_c', object: 'chat', text: 'Two incidents today.', usage: { checks: 4 } }));
      if (req.url.startsWith('/v1/monitors') && req.method === 'GET' && !req.url.includes('mon_1')) return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mon_1' }, { id: 'mon_2' }] }));
      if (req.url === '/v1/monitors' && req.method === 'POST') { res.statusCode = 201; return res.end(JSON.stringify({ id: 'mon_9', object: 'monitor', ...JSON.parse(body) })); }
      if (req.url === '/v1/monitors/mon_1' && req.method === 'GET') return res.end(JSON.stringify({ id: 'mon_1', status: 'active',
        schedule: { min_interval_seconds: 60, max_interval_seconds: 900, hours: null, motion: true }, incident_rules: { confirm_checks: 2, clear_checks: 2, max_open_minutes: 1440, update_every_minutes: null } }));
      if (req.url === '/v1/monitors/mon_1' && req.method === 'PATCH') return res.end(JSON.stringify({ id: 'mon_1', ...JSON.parse(body) }));
      if (req.url === '/v1/monitors/mon_1' && req.method === 'DELETE') return res.end(JSON.stringify({ id: 'mon_1', object: 'monitor', deleted: true }));
      if (/^\/v1\/monitors\/mon_1\/(pause|resume)$/.test(req.url)) return res.end(JSON.stringify({ id: 'mon_1', status: req.url.endsWith('pause') ? 'paused' : 'active' }));
      if (req.url.startsWith('/v1/runs?')) return res.end(JSON.stringify({ object: 'list', data: [{ id: 'run_1' }, { id: 'run_2' }], has_more: false }));
      if (req.url === '/v1/runs/run_1') return res.end(JSON.stringify({ id: 'run_1', object: 'run', result: { flagged: false } }));
      if (req.url === '/v1/balance') return res.end(JSON.stringify({ balance_eur: '5' }));
      res.statusCode = 404; res.end(JSON.stringify({ error: { code: 'not_found' } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function http(opts, auth) {
  const url = new URL(opts.url);
  for (const [k, v] of Object.entries(opts.qs || {})) url.searchParams.set(k, v);
  const res = await fetch(url, { method: opts.method, headers: { ...(opts.headers || {}), ...(auth ? { Authorization: 'Bearer cmly_sk_test_x' } : {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (opts.encoding === 'arraybuffer') {
    const body = Buffer.from(await res.arrayBuffer());
    return opts.returnFullResponse ? { body, headers: Object.fromEntries(res.headers) } : body;
  }
  return res.json();
}

function ctx(params, items = [{ json: {} }], binary = null) {
  const statics = {};
  return {
    getInputData: () => items,
    getNodeParameter: (name, i, fallback) => (name in params ? params[name] : fallback),
    getCredentials: async () => ({ apiKey: 'cmly_sk_test_x', baseUrl: base }),
    getNode: () => ({ name: 'Camly', type: 'camly', typeVersion: 1 }),
    continueOnFail: () => false,
    getWorkflowStaticData: () => statics,
    getNodeWebhookUrl: () => 'https://n8n.example/webhook/abc',
    helpers: {
      httpRequestWithAuthentication: (_c, opts) => http(opts, true),
      httpRequest: (opts) => http(opts, false),
      assertBinaryData: () => { if (!binary) throw new Error('no binary'); },
      getBinaryDataBuffer: async () => binary,
      prepareBinaryData: async (buf, fileName, mimeType) => ({ data: buf.toString('base64'), fileName, mimeType }),
      returnJsonArray: (a) => a.map((json) => ({ json })),
    },
    statics,
  };
}

test('a yes/no question on the input picture sends the config, the picture and the idempotency key', async () => {
  seen.length = 0;
  const c = ctx({ resource: 'picture', operation: 'check', askWith: 'question', checkType: 'event', question: 'Is the door open?',
    imageSource: 'binary', binaryPropertyName: 'data', checkOptions: { idempotencyKey: 'k1', language: 'fr' } }, [{ json: {} }], Buffer.from('jpeg'));
  const [[out]] = await new Camly().execute.call(c);
  assert.equal(out.json.result.flagged, true);
  assert.equal(seen[0].auth, 'Bearer cmly_sk_test_x');
  assert.equal(seen[0].idem, 'k1');
  assert.deepEqual(seen[0].body, { image: Buffer.from('jpeg').toString('base64'), config: { type: 'event', question: 'Is the door open?', language: 'fr' } });
});

test('detect sends the classes; a saved agent sends its id and version', async () => {
  seen.length = 0;
  await new Camly().execute.call(ctx({ resource: 'picture', operation: 'check', askWith: 'question', checkType: 'detect', classes: 'person, forklift',
    imageSource: 'binary', binaryPropertyName: 'data', checkOptions: {} }, [{ json: {} }], Buffer.from('x')));
  assert.deepEqual(seen[0].body.config, { type: 'detect', classes: ['person', 'forklift'] });
  await new Camly().execute.call(ctx({ resource: 'picture', operation: 'check', askWith: 'agent', agentId: 'agt_1',
    imageSource: 'binary', binaryPropertyName: 'data', checkOptions: { version: '3' } }, [{ json: {} }], Buffer.from('x')));
  assert.equal(seen[1].body.agent, 'agt_1'); assert.equal(seen[1].body.version, '3'); assert.equal(seen[1].body.config, undefined);
});

test('incidents come out one item each, the evidence as binary', async () => {
  const [items] = await new Camly().execute.call(ctx({ resource: 'incident', operation: 'getAll', incidentFilters: { status: 'open', limit: 5 } }));
  assert.deepEqual(items.map((x) => x.json.id), ['inc_1', 'inc_2']);
  assert.match(seen.at(-1).url, /status=open/);
  const [[ev]] = await new Camly().execute.call(ctx({ resource: 'incident', operation: 'evidence', incidentId: 'inc_1', binaryOutput: 'data' }));
  assert.equal(ev.binary.data.mimeType, 'image/jpeg'); assert.equal(ev.binary.data.fileName, 'inc_1.jpg');
});

test('the trigger registers its address and keeps the secret', async () => {
  seen.length = 0;
  const c = ctx({ events: ['incident.opened'] });
  const t = new CamlyTrigger();
  assert.equal(await t.webhookMethods.default.create.call(c), true);
  assert.deepEqual(seen[0].body, { url: 'https://n8n.example/webhook/abc', event_types: ['incident.opened'] });
  assert.equal(c.statics.endpointId, 'whe_1'); assert.equal(c.statics.secret, 'whsec_test');
});

test('signatures: good, tampered, stale', () => {
  const body = '{"type":"incident.opened"}'; const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', 's').update(`${t}.${body}`).digest('hex');
  assert.equal(signatureIsValid(`t=${t},v1=${v1}`, body, 's'), true);
  assert.equal(signatureIsValid(`t=${t},v1=${v1}`, body + ' ', 's'), false);
  assert.equal(signatureIsValid(`t=${t - 400},v1=${createHmac('sha256', 's').update(`${t - 400}.${body}`).digest('hex')}`, body, 's'), false);
  assert.equal(signatureIsValid('', body, 's'), false);
});

test('the trigger refuses an unsigned call and passes a signed one', async () => {
  const body = { type: 'incident.opened', data: { incident: { camera: 'cam_1' } } }; const raw = Buffer.from(JSON.stringify(body));
  const t = Math.floor(Date.now() / 1000); const v1 = createHmac('sha256', 'whsec_test').update(`${t}.`).update(raw).digest('hex');
  let status = 0;
  const mk = (header, camera = '') => ({ ...ctx({ options: camera ? { camera } : {} }), getRequestObject: () => ({ rawBody: raw, body, headers: { 'camly-signature': header } }),
    getResponseObject: () => ({ status: (s) => { status = s; return { send: () => {} }; } }), getWorkflowStaticData: () => ({ secret: 'whsec_test' }) });
  assert.deepEqual(await new CamlyTrigger().webhook.call(mk('t=1,v1=00')), { noWebhookResponse: true }); assert.equal(status, 401);
  const ok = await new CamlyTrigger().webhook.call(mk(`t=${t},v1=${v1}`));
  assert.equal(ok.workflowData[0][0].json.type, 'incident.opened');
  assert.deepEqual(await new CamlyTrigger().webhook.call(mk(`t=${t},v1=${v1}`, 'cam_2')), { noWebhookResponse: true });
});

test('a look-back search sends the window and the items, waits, and returns the ranked pictures', async () => {
  seen.length = 0;
  const [[out]] = await new Camly().execute.call(ctx({ resource: 'lookback', operation: 'search', lookbackCamera: 'cam_1',
    lookbackFrom: '2026-11-30T19:28:00+01:00', lookbackTo: '2026-11-30T19:35:00+01:00', searchWith: 'find', lookbackResults: 'best',
    findItems: { item: [{ description: 'a sandwich wrapped in white paper', count: 2, key: '' }, { description: '', count: 1, key: 'paper_bag' }, { description: ' ', count: 1, key: '' }] },
    lookbackOptions: { top: 3, max_pictures: 40, condition: 'a courier stands at the counter', maxWait: 30 } }));
  assert.equal(seen[0].url, '/v1/cameras/cam_1/lookback');
  assert.deepEqual(seen[0].body, { from: '2026-11-30T19:28:00+01:00', to: '2026-11-30T19:35:00+01:00', results: 'best', top: 3, max_pictures: 40,
    config: { type: 'find', items: [{ description: 'a sandwich wrapped in white paper', count: 2 }, { item: 'paper_bag' }], question: 'a courier stands at the counter' } });
  assert.equal(out.json.status, 'found');
  assert.deepEqual(Object.keys(out.binary), ['picture_1', 'picture_2']);
  assert.equal(out.binary.picture_2.fileName, 'lbk_1-2.jpg'); assert.equal(out.binary.picture_1.mimeType, 'image/jpeg');
  assert.deepEqual(seen.filter((r) => r.url === '/v1/lookbacks/lbk_1').length, 2);
});

test('a look-back without waiting returns at once; a question and a saved agent send their own body', async () => {
  seen.length = 0;
  const base_ = { resource: 'lookback', operation: 'search', lookbackCamera: 'cam_1', lookbackFrom: '2026-11-30T18:28:00Z', lookbackTo: '2026-11-30T18:35:00Z', lookbackResults: 'first', lookbackWait: false };
  const [[out]] = await new Camly().execute.call(ctx({ ...base_, searchWith: 'question', lookbackQuestion: 'Is a courier at the counter?', lookbackOptions: { language: 'fr', top: 3 } }));
  assert.equal(out.json.status, 'pending'); assert.equal(out.binary, undefined); assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].body, { from: '2026-11-30T18:28:00Z', to: '2026-11-30T18:35:00Z', results: 'first', config: { type: 'event', question: 'Is a courier at the counter?', language: 'fr' } });
  await new Camly().execute.call(ctx({ ...base_, searchWith: 'agent', lookbackAgent: 'agt_9', lookbackOptions: { agent_version: 2, only_motion: true } }));
  assert.deepEqual(seen[1].body, { from: '2026-11-30T18:28:00Z', to: '2026-11-30T18:35:00Z', results: 'first', agent: 'agt_9', agent_version: 2, only_motion: true });
});

test('a look-back needs a time zone and at least one item', async () => {
  const p = { resource: 'lookback', operation: 'search', lookbackCamera: 'cam_1', lookbackFrom: '2026-11-30T19:28:00', lookbackTo: '2026-11-30T19:35:00+01:00', searchWith: 'find', lookbackResults: 'first', findItems: { item: [] }, lookbackOptions: {} };
  await assert.rejects(new Camly().execute.call(ctx(p)), /time zone/);
  await assert.rejects(new Camly().execute.call(ctx({ ...p, lookbackFrom: '2026-11-30T19:28:00+01:00' })), /at least one item/);
});

test('get a look-back: the single picture of a first match, none when nothing was found', async () => {
  const [[one]] = await new Camly().execute.call(ctx({ resource: 'lookback', operation: 'get', lookbackId: 'lbk_first', lookbackOptions: { prefix: 'proof', fileName: 'order-4F2' } }));
  assert.deepEqual(Object.keys(one.binary), ['proof_1']); assert.equal(one.binary.proof_1.fileName, 'order-4F2-1.jpg');
  const [[none]] = await new Camly().execute.call(ctx({ resource: 'lookback', operation: 'get', lookbackId: 'lbk_none', lookbackOptions: {} }));
  assert.equal(none.json.reason, 'exhausted'); assert.equal(none.binary, undefined);
});

test('cameras can be listed by tag and by bridge', async () => {
  const [items] = await new Camly().execute.call(ctx({ resource: 'camera', operation: 'getAll', cameraFilters: { tag: 'store-8841', bridge: 'br_1' } }));
  assert.equal(items[0].json.id, 'cam_1');
  assert.match(seen.at(-1).url, /bridge=br_1/); assert.match(seen.at(-1).url, /tag=store-8841/);
});

test('chat about the incidents sends the history, the new message and the scope, without streaming', async () => {
  seen.length = 0;
  const [[out]] = await new Camly().execute.call(ctx({ resource: 'chat', operation: 'message', chatMessage: 'And yesterday?', chatAbout: 'incidents',
    chatIncidents: { camera: 'cam_1', hours: 48 }, chatOptions: { language: 'fr', history: '[{"role":"user","content":"What happened today?"},{"role":"assistant","content":"Two incidents."}]' } }));
  assert.equal(out.json.text, 'Two incidents today.');
  assert.deepEqual(seen[0].body, { messages: [{ role: 'user', content: 'What happened today?' }, { role: 'assistant', content: 'Two incidents.' }, { role: 'user', content: 'And yesterday?' }],
    stream: false, incidents: { camera: 'cam_1', hours: 48 }, language: 'fr' });
});

test('chat about a picture sends the picture and no incident scope; a broken history is refused', async () => {
  seen.length = 0;
  await new Camly().execute.call(ctx({ resource: 'chat', operation: 'message', chatMessage: 'What is on the counter?', chatAbout: 'picture',
    chatImageSource: 'binary', chatBinaryProperty: 'data', chatOptions: {} }, [{ json: {} }], Buffer.from('jpeg')));
  assert.deepEqual(seen[0].body, { messages: [{ role: 'user', content: 'What is on the counter?' }], stream: false, image: Buffer.from('jpeg').toString('base64') });
  await assert.rejects(new Camly().execute.call(ctx({ resource: 'chat', operation: 'message', chatMessage: 'x', chatAbout: 'incidents', chatIncidents: {}, chatOptions: { history: '{oops' } })), /not valid JSON/);
});

test('a monitor is created with its schedule and rules grouped as the API wants them', async () => {
  seen.length = 0;
  const [[out]] = await new Camly().execute.call(ctx({ resource: 'monitor', operation: 'create', monitorName: 'Exit clear', monitorCamera: 'cam_1', monitorAgent: 'agt_1',
    monitorSettings: { min_interval_seconds: 30, motion: false, confirm_checks: 3, webhook_endpoint: 'whe_1' } }));
  assert.equal(out.json.id, 'mon_9');
  assert.deepEqual(seen[0].body, { name: 'Exit clear', camera: 'cam_1', agent: 'agt_1', schedule: { min_interval_seconds: 30, motion: false }, incident_rules: { confirm_checks: 3 }, webhook_endpoint: 'whe_1' });
});

test('a monitor update keeps the settings it does not change', async () => {
  seen.length = 0;
  await new Camly().execute.call(ctx({ resource: 'monitor', operation: 'update', monitorId: 'mon_1', monitorChanges: { max_interval_seconds: 300, name: 'Exit' } }));
  assert.equal(seen[0].method, 'GET');
  assert.deepEqual(seen[1].body, { schedule: { min_interval_seconds: 60, max_interval_seconds: 300, motion: true }, name: 'Exit' });
  await assert.rejects(new Camly().execute.call(ctx({ resource: 'monitor', operation: 'update', monitorId: 'mon_1', monitorChanges: {} })), /at least one change/);
});

test('monitors: list by camera, get, pause, resume, delete', async () => {
  seen.length = 0;
  const [items] = await new Camly().execute.call(ctx({ resource: 'monitor', operation: 'getAll', monitorFilters: { camera: 'cam_1' } }));
  assert.deepEqual(items.map((x) => x.json.id), ['mon_1', 'mon_2']);
  assert.match(seen[0].url, /camera=cam_1/);
  for (const [operation, method, tail] of [['get', 'GET', ''], ['pause', 'POST', '/pause'], ['resume', 'POST', '/resume'], ['delete', 'DELETE', '']]) {
    await new Camly().execute.call(ctx({ resource: 'monitor', operation, monitorId: 'mon_1' }));
    assert.equal(seen.at(-1).method, method); assert.equal(seen.at(-1).url, `/v1/monitors/mon_1${tail}`);
  }
});

test('past checks: one by id, many with filters and a limit', async () => {
  seen.length = 0;
  const [[one]] = await new Camly().execute.call(ctx({ resource: 'run', operation: 'get', runId: 'run_1' }));
  assert.equal(one.json.result.flagged, false);
  const [items] = await new Camly().execute.call(ctx({ resource: 'run', operation: 'getAll', limit: 20, runFilters: { monitor: 'mon_1', from: '2026-11-30T00:00:00+01:00' } }));
  assert.deepEqual(items.map((x) => x.json.id), ['run_1', 'run_2']);
  assert.match(seen[1].url, /limit=20/); assert.match(seen[1].url, /monitor=mon_1/); assert.match(seen[1].url, /from=2026-11-30T00%3A00%3A00%2B01%3A00/);
});
