const assert = require('assert');
const nock = require('nock').default;
const helper = require('node-red-node-test-helper');
const dhNode = require('../index.js');

helper.init(require.resolve('node-red'));

const API = 'https://api.dreamhost.com';
const KEY = 'TESTKEY123';
const V4 = '203.0.113.7';
const V6 = '2001:db8::1';
const DNS = '/v1/dns/example.com';

/**
 * Builds the test flow.
 * @param {string} subdomain - configured sub-domain
 * @return {object[]} flow
 */
const makeFlow = (subdomain, domain = 'example.com') => [
  {
    id: 'n1',
    type: 'Dreamhost DNS Updater',
    domain,
    subdomain,
    wires: [['n2']],
  },
  {id: 'n2', type: 'helper'},
];
const credentials = {n1: {apiKey: KEY}};

const rec = (type, value, extra) => Object.assign({
  name: 'home',
  type,
  value,
  isProtected: false,
}, extra);

/**
 * Creates a nock scope that requires the test API key.
 * @return {object} nock scope
 */
const api = () => nock(API).matchHeader('authorization', 'Bearer ' + KEY);

/**
 * Mocks the record listing.
 * @param {object[]} records - records to return
 * @param {string} [name] - expected name query
 * @return {object} interceptor
 */
const list = (records, name = 'home') => api().get(DNS)
    .query({name, type: 'A,AAAA'}).reply(200, {data: records});

/**
 * Mocks a record creation, asserting the body.
 * @param {string} type - A or AAAA
 * @param {string} ip - IP address
 * @param {string} taskId - task id to return
 * @return {object} interceptor
 */
const post = (type, ip, taskId) => api().post(DNS, {
  records: [{name: 'home', type, fields: {ip}}],
}).reply(202, {taskId, status: 'scheduled'});

/**
 * Mocks a record update, asserting the body.
 * @param {string} type - A or AAAA
 * @param {string} value - listed value
 * @param {string} ip - new IP
 * @param {string} taskId - task id to return
 * @return {object} interceptor
 */
const put = (type, value, ip, taskId) => api().put(DNS, {
  currentRecord: {name: 'home', type, value},
  newRecord: {name: 'home', type, fields: {ip}},
}).reply(202, {taskId, status: 'scheduled'});

const task = (taskId, type, ip, status = 'scheduled') =>
  ({taskId, type, name: 'home', ip, status});

let outputs = 0;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * Loads the flow, injects a message and resolves with the output payload.
 * @param {*} payload - msg.payload to inject
 * @param {function} [setup] - called with the n1 node before injecting
 * @param {string} [topic] - msg.topic
 * @param {object} [opts] - {subdomain, domain, creds}
 * @return {Promise<object>}
 */
async function run(payload, setup, topic, opts = {}) {
  outputs = 0;
  await helper.load(dhNode, makeFlow(opts.subdomain === undefined ?
    'home' : opts.subdomain, opts.domain), opts.creds || credentials);
  const n1 = helper.getNode('n1');
  const n2 = helper.getNode('n2');
  if (setup) setup(n1);
  const out = new Promise((resolve) =>
    n2.on('input', (m) => {
      outputs++;
      resolve(m.payload);
    }));
  const msg = {payload};
  if (topic !== undefined) msg.topic = topic;
  n1.receive(msg);
  return out;
}
const ips = {publicIPv4: V4, publicIPv6: V6};

/**
 * Captures every log call of a node.
 * @param {string[]} logged - sink
 * @return {function} setup function for run()
 */
const capture = (logged) => (n1) => {
  for (const m of ['log', 'debug', 'trace', 'warn', 'error']) {
    n1[m] = (...args) => logged.push(args.map(String).join(' '));
  }
};

describe('Dreamhost DNS Updater', function() {
  let unmatched;
  const onNoMatch = (req) => unmatched.push(req.method + ' ' + req.path);

  before(function() {
    nock.disableNetConnect();
  });
  beforeEach(function() {
    unmatched = [];
    nock.emitter.on('no match', onNoMatch);
  });
  afterEach(async function() {
    await helper.unload();
    const pending = nock.pendingMocks();
    nock.emitter.removeListener('no match', onNoMatch);
    nock.cleanAll();
    await helper.stopServer();
    assert.deepStrictEqual(unmatched, []);
    assert.deepStrictEqual(pending, []);
  });
  after(function() {
    nock.enableNetConnect();
  });

  it('loads with its config', async function() {
    await helper.load(dhNode, makeFlow('home'), credentials);
    assert.strictEqual(helper.getNode('n1').recordName, 'home');
  });

  it('uses @ for an empty sub-domain', async function() {
    list([rec('A', V4, {name: '@'}), rec('AAAA', V6, {name: '@'})], '@');
    const p = await run(ips, null, undefined, {subdomain: ''});
    assert.strictEqual(p.error, false);
    assert.deepStrictEqual(p.tasks, []);
  });

  it('creates a missing A record', async function() {
    list([rec('AAAA', V6)]);
    post('A', V4, 't1');
    const p = await run(ips);
    assert.deepStrictEqual(p, {
      error: false,
      errorMsg: '',
      errorCode: undefined,
      retryAfter: undefined,
      pending: true,
      updatedIPv4: true,
      updatedIPv6: false,
      tasks: [task('t1', 'A', V4)],
      checks: 0,
      publicIPv4: V4,
      publicIPv6: V6,
    });
  });

  it('updates a changed AAAA record with the listed value', async function() {
    list([rec('A', V4), rec('AAAA', '2001:DB8:0:0:0:0:0:2')]);
    put('AAAA', '2001:DB8:0:0:0:0:0:2', V6, 't2');
    const p = await run(ips);
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.updatedIPv6, true);
    assert.deepStrictEqual(p.tasks, [task('t2', 'AAAA', V6)]);
  });

  it('does nothing when records match', async function() {
    list([rec('A', V4), rec('AAAA', '2001:0DB8:0:0:0:0:0:1')]);
    const p = await run(ips);
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.pending, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.updatedIPv6, false);
    assert.deepStrictEqual(p.tasks, []);
  });

  it('updates both A and AAAA', async function() {
    list([rec('A', '198.51.100.1'), rec('AAAA', '2001:db8::2')]);
    put('A', '198.51.100.1', V4, 't1');
    put('AAAA', '2001:db8::2', V6, 't2');
    const p = await run(ips);
    assert.strictEqual(p.tasks.length, 2);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.updatedIPv6, true);
    assert.strictEqual(p.pending, true);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('reports a protected record and still handles the other',
      async function() {
        list([rec('A', '198.51.100.1', {
          isProtected: true, managedBy: 'DreamHost Panel',
        })]);
        post('AAAA', V6, 't3');
        const p = await run(ips);
        assert.strictEqual(p.error, true);
        assert.strictEqual(p.errorCode, 'dns_record_protected');
        assert.strictEqual(p.errorMsg,
            'create A record: dns_record_protected: record is managed by ' +
            'DreamHost Panel');
        assert.strictEqual(p.updatedIPv4, false);
        assert.deepStrictEqual(p.tasks, [task('t3', 'AAAA', V6)]);
      });

  it('keeps the accepted A task when AAAA is rejected', async function() {
    list([]);
    post('A', V4, 't1');
    api().post(DNS).reply(409, {
      code: 'dns_record_already_exists',
      message: 'exists',
      correlationId: 'c1',
    });
    const p = await run(ips);
    assert.strictEqual(p.tasks.length, 1);
    assert.strictEqual(p.pending, true);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorCode, 'dns_record_already_exists');
    assert.ok(p.errorMsg.includes('correlation c1'));
    assert.ok(p.errorMsg.startsWith('create AAAA record: 409 '));
  });

  it('stops when listing fails', async function() {
    api().get(DNS).query(true).reply(401, {
      code: 'invalid_api_key', message: 'bad key', correlationId: 'c9',
    });
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.deepStrictEqual(p.tasks, []);
    assert.strictEqual(p.errorCode, 'invalid_api_key');
    assert.strictEqual(p.errorMsg,
        'list records: 401 invalid_api_key: bad key (correlation c9)');
  });

  it('reports retryAfter on 429', async function() {
    list([]);
    api().post(DNS).reply(429, {code: 'rate_limited', message: 'slow'},
        {'Retry-After': '30'});
    api().post(DNS).reply(429, {code: 'rate_limited', message: 'slow'},
        {'Retry-After': '30'});
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.retryAfter, 30);
    assert.strictEqual(p.errorCode, 'rate_limited');
  });

  it('ignores an invalid IPv4 in the payload', async function() {
    list([rec('AAAA', V6)]);
    const p = await run({
      publicIPv4: 'not-an-ip', publicIPv6: V6, ipLookupTimeout: 1,
    });
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.publicIPv4, undefined);
    assert.strictEqual(p.publicIPv6, V6);
  });

  it('checks a scheduled task', async function() {
    api().get('/v1/tasks/t1').reply(200, {taskId: 't1', status: 'success'});
    const p = await run({
      error: false, pending: true, updatedIPv4: true, updatedIPv6: false,
      tasks: [task('t1', 'A', V4)], checks: 0, publicIPv4: V4,
      publicIPv6: V6,
    }, null, 'status');
    assert.strictEqual(p.pending, false);
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.checks, 1);
    assert.strictEqual(p.tasks[0].status, 'success');
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.publicIPv4, V4);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('does not re-fetch finished tasks', async function() {
    const p = await run({
      tasks: [task('t1', 'A', V4, 'success')], checks: 2,
    }, null, 'status');
    assert.strictEqual(p.pending, false);
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.checks, 3);
  });

  it('reports a failed task', async function() {
    api().get('/v1/tasks/t1').reply(200, {taskId: 't1', status: 'failure'});
    const p = await run({tasks: [task('t1', 'A', V4)]}, null, 'status');
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.pending, false);
    assert.ok(p.errorMsg.includes(
        'A record home task t1 ended with status failure'));
  });

  it('keeps the task scheduled when the check is rate limited',
      async function() {
        api().get('/v1/tasks/t1').reply(429,
            {code: 'rate_limited', message: 'slow'}, {'Retry-After': '30'});
        const p = await run({tasks: [task('t1', 'A', V4)]}, null, 'status');
        assert.strictEqual(p.tasks[0].status, 'scheduled');
        assert.strictEqual(p.pending, true);
        assert.strictEqual(p.error, true);
        assert.strictEqual(p.retryAfter, 30);
        assert.strictEqual(p.checks, 1);
        assert.ok(p.errorMsg.startsWith('check task t1: 429 '));
      });

  for (const bad of ['x', {tasks: []}, {}]) {
    it('rejects a status check with ' + JSON.stringify(bad), async function() {
      const p = await run(bad, null, 'status');
      assert.strictEqual(p.error, true);
      assert.strictEqual(p.errorMsg, 'no tasks to check');
      assert.strictEqual(p.pending, false);
    });
  }

  it('errors on a scheduled task without taskId', async function() {
    const p = await run({
      tasks: [{type: 'A', name: 'home', ip: V4, status: 'scheduled'}],
    }, null, 'status');
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.includes('taskId'));
  });

  it('errors on a blank API key without a request', async function() {
    const p = await run(ips, null, undefined, {creds: {n1: {}}});
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg,
        'API key is not set: enter a DreamHost v1 API key with ' +
        'dns:read and dns:write permissions');
  });

  it('errors on a blank domain without a request', async function() {
    const p = await run(ips, null, undefined, {domain: '  '});
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg,
        'domain is not set: enter the DreamHost domain on this node');
    assert.deepStrictEqual(p.tasks, []);
  });

  it('reports a 2xx reply without a task ID', async function() {
    list([rec('AAAA', '2001:db8::2')]);
    api().post(DNS).reply(202, {status: 'scheduled'});
    put('AAAA', '2001:db8::2', V6, 't2');
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg,
        'create A record: DreamHost returned no task ID');
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.updatedIPv6, true);
    assert.deepStrictEqual(p.tasks, [task('t2', 'AAAA', V6)]);
  });

  it('trims the API key it sends and redacts', async function() {
    const logged = [];
    api().get(DNS).query(true).replyWithError('boom ' + KEY);
    const p = await run(ips, capture(logged), undefined,
        {creds: {n1: {apiKey: '  ' + KEY + ' '}}});
    assert.ok(p.errorMsg.startsWith('list records: '));
    assert.ok(!JSON.stringify(p).includes(KEY));
  });

  it('redacts the API key from a network error on list', async function() {
    const logged = [];
    api().get(DNS).query(true).replyWithError('boom ' + KEY);
    const p = await run(ips, capture(logged));
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.startsWith('list records: '));
    assert.ok(!JSON.stringify(p).includes(KEY));
    assert.ok(logged.length > 0);
    assert.ok(!logged.some((l) => l.includes(KEY)));
  });

  it('redacts the API key from a network error on POST', async function() {
    const logged = [];
    list([]);
    api().post(DNS).times(2).replyWithError('boom ' + KEY);
    const p = await run(ips, capture(logged));
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.includes('create A record: '));
    assert.ok(!JSON.stringify(p).includes(KEY));
    assert.ok(logged.length > 0);
    assert.ok(!logged.some((l) => l.includes(KEY)));
  });

  it('public-ip exposes publicIpv4 and publicIpv6', async function() {
    const m = await import('public-ip');
    assert.strictEqual(typeof m.publicIpv4, 'function');
    assert.strictEqual(typeof m.publicIpv6, 'function');
  });

  it('ships an importable example flow wiring the status loop', function() {
    const flow = JSON.parse(require('fs').readFileSync(
        require('path').join(__dirname, '..', 'examples',
            'dreamhost-dns-updater.json'), 'utf8'));
    const byId = new Map(flow.map((n) => [n.id, n]));
    assert.strictEqual(byId.size, flow.length);
    const updaters = flow.filter((n) => n.type === 'Dreamhost DNS Updater');
    assert.strictEqual(updaters.length, 1);
    const updater = updaters[0];
    const inject = flow.find((n) => n.type === 'inject');
    assert.strictEqual(inject.repeat, '600');
    const delay = flow.find((n) => n.type === 'delay');
    assert.strictEqual(delay.timeout, '120');
    assert.strictEqual(delay.timeoutUnits, 'seconds');
    const change = flow.find((n) => n.type === 'change');
    assert.ok(change.rules.some((r) => r.p === 'topic' && r.to === 'status'));
    assert.ok(change.wires.flat().includes(updater.id));
    assert.ok(inject.wires.flat().includes(updater.id));
    const targets = updater.wires.flat().map((id) => byId.get(id));
    assert.ok(targets.some((n) => n.property === 'payload.error'));
    assert.ok(targets.some((n) => n.property === 'payload.pending'));
    flow.forEach((n) => (n.wires || []).flat().forEach(
        (id) => assert.ok(byId.has(id), 'dangling wire ' + id)));
  });
});
