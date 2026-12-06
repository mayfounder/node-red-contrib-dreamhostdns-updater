const assert = require('assert');
const nock = require('nock').default;
const helper = require('node-red-node-test-helper');
const dhNode = require('../index.js');
const {NO_ACCOUNT, NO_KEY} = require('../lib/node-common');

helper.init(require.resolve('node-red'));

const API = 'https://api.dreamhost.com';
const KEY = 'TESTKEY123';
const V4 = '203.0.113.7';
const V6 = '2001:db8::1';
const DNS = '/v1/dns/example.com';

/**
 * Builds the test flow.
 * @param {string} subdomain - configured sub-domain
 * @param {string} [domain] - configured domain
 * @param {string} [ipVersion] - configured ipVersion (omitted if unset)
 * @return {object[]} flow
 */
const makeFlow = (subdomain, domain = 'example.com', ipVersion) => [
  {id: 'acc', type: 'dreamhost-account', name: 'test account'},
  {
    id: 'n1',
    type: 'Dreamhost DNS Updater',
    account: 'acc',
    domain,
    subdomain,
    ...(ipVersion === undefined ? {} : {ipVersion}),
    wires: [['done'], ['pending']],
  },
  {id: 'done', type: 'helper'},
  {id: 'pending', type: 'helper'},
];
const credentials = {acc: {apiKey: KEY}};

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

/**
 * Mocks the HTTPS public IP services of one family. Public-ip asks two
 * services in parallel and the loser may never be consumed, so both are
 * optional.
 * @param {string} host2 - second service URL (api.ipify.org or api6)
 * @param {number} status - HTTP status to answer
 * @param {string} body - body to answer
 */
const ipServices = (host2, status, body) => {
  for (const host of ['https://icanhazip.com', host2]) {
    nock(host).get('/').optionally().reply(status, body);
  }
};

const task = (taskId, type, ip, status = 'scheduled') =>
  ({taskId, type, name: 'home', ip, status});

let outputs = 0;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * Loads the flow, injects a message and resolves with the output.
 * @param {*} payload - msg.payload to inject
 * @param {function} [setup] - called with the n1 node before injecting
 * @param {object} [opts] - {subdomain, domain, creds, flow, topic}
 * @return {Promise<{payload: object, output: string}>}
 */
async function run(payload, setup, opts = {}) {
  outputs = 0;
  const sub = opts.subdomain === undefined ? 'home' : opts.subdomain;
  await helper.load(dhNode,
      opts.flow || makeFlow(sub, opts.domain, opts.ipVersion),
      opts.creds || credentials);
  const n1 = helper.getNode('n1');
  if (setup) setup(n1);
  const out = new Promise((resolve) => {
    for (const name of ['done', 'pending']) {
      helper.getNode(name).on('input', (m) => {
        outputs++;
        resolve({payload: m.payload, output: name});
      });
    }
  });
  const msg = {payload};
  if (opts.topic !== undefined) msg.topic = opts.topic;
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
    const {payload: p} = await run(ips, null, {subdomain: ''});
    assert.strictEqual(p.error, false);
    assert.deepStrictEqual(p.tasks, []);
  });

  it('creates a missing A record', async function() {
    list([rec('AAAA', V6)]);
    post('A', V4, 't1');
    const {payload: p} = await run(ips);
    assert.deepStrictEqual(p, {
      error: false,
      errorMsg: '',
      updateErrorMsg: '',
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
    const {payload: p} = await run(ips);
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.updatedIPv6, true);
    assert.deepStrictEqual(p.tasks, [task('t2', 'AAAA', V6)]);
  });

  it('shows which records it scheduled as a blue dot', async function() {
    list([rec('A', '198.51.100.1'), rec('AAAA', '2001:db8::2')]);
    put('A', '198.51.100.1', V4, 't1');
    put('AAAA', '2001:db8::2', V6, 't2');
    const statuses = [];
    const {output} = await run(ips, (n1) => {
      n1.status = (s) => statuses.push(s);
    });
    assert.strictEqual(output, 'pending');
    assert.deepStrictEqual(statuses.at(-1),
        {fill: 'blue', shape: 'dot', text: 'A, AAAA changes scheduled'});
  });

  it('does nothing when records match', async function() {
    list([rec('A', V4), rec('AAAA', '2001:0DB8:0:0:0:0:0:1')]);
    const {payload: p} = await run(ips);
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
    const {payload: p} = await run(ips);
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
        const {payload: p} = await run(ips);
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
    const {payload: p} = await run(ips);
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
    const {payload: p} = await run(ips);
    assert.strictEqual(p.error, true);
    assert.deepStrictEqual(p.tasks, []);
    assert.strictEqual(p.errorCode, 'invalid_api_key');
    assert.strictEqual(p.errorMsg,
        'list records: 401 invalid_api_key: bad key (correlation c9)');
  });

  it('looks up the IPv4 over HTTPS, not DNS', async function() {
    ipServices('https://api.ipify.org', 200, V4);
    list([rec('A', '198.51.100.9')]);
    put('A', '198.51.100.9', V4, 't9');
    const {payload: p} = await run({}, null, {ipVersion: 'v4'});
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.publicIPv4, V4);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.publicIPv6, undefined);
  });

  it('touches only A records with ipVersion v4', async function() {
    list([rec('A', V4), rec('AAAA', '2001:db8::2')]);
    const {payload: p, output} = await run(ips, null, {ipVersion: 'v4'});
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, false);
    assert.deepStrictEqual(p.tasks, []);
    assert.strictEqual(p.updatedIPv6, false);
    assert.strictEqual(p.publicIPv6, undefined);
  });

  it('touches only AAAA records with ipVersion v6', async function() {
    list([rec('A', '198.51.100.9'), rec('AAAA', V6)]);
    const {payload: p, output} = await run(ips, null, {ipVersion: 'v6'});
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, false);
    assert.deepStrictEqual(p.tasks, []);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.publicIPv4, undefined);
  });

  it('treats a missing ipVersion as both', async function() {
    // same as 'creates a missing A record': makeFlow sets no ipVersion
    list([rec('AAAA', V6)]);
    post('A', V4, 't1');
    const {payload: p} = await run(ips);
    assert.strictEqual(p.publicIPv4, V4);
    assert.strictEqual(p.publicIPv6, V6);
    assert.strictEqual(p.updatedIPv4, true);
  });

  it('treats an unknown ipVersion as both', async function() {
    list([rec('AAAA', V6)]);
    post('A', V4, 't1');
    const {payload: p} = await run(ips, null, {ipVersion: 'bogus'});
    assert.strictEqual(p.publicIPv6, V6);
    assert.strictEqual(p.updatedIPv4, true);
  });

  it('names only IPv4 when the v4 lookup fails', async function() {
    ipServices('https://api.ipify.org', 500, 'oops');
    const {payload: p, output} = await run({ipLookupTimeout: 1}, null,
        {ipVersion: 'v4'});
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg, 'public IP lookup: could not determine ' +
      'a public IPv4 address; set payload.publicIPv4');
  });

  it('reports retryAfter on 429', async function() {
    list([]);
    api().post(DNS).reply(429, {code: 'rate_limited', message: 'slow'},
        {'Retry-After': '30'});
    api().post(DNS).reply(429, {code: 'rate_limited', message: 'slow'},
        {'Retry-After': '30'});
    const {payload: p} = await run(ips);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.retryAfter, 30);
    assert.strictEqual(p.errorCode, 'rate_limited');
  });

  it('ignores an invalid IPv4 in the payload', async function() {
    ipServices('https://api.ipify.org', 500, 'oops');
    list([rec('AAAA', V6)]);
    const {payload: p} = await run({
      publicIPv4: 'not-an-ip', publicIPv6: V6, ipLookupTimeout: 1,
    });
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.publicIPv4, undefined);
    assert.strictEqual(p.publicIPv6, V6);
  });

  it('errors on a blank API key without a request', async function() {
    const {payload: p, output} = await run(ips, null,
        {creds: {acc: {apiKey: '  '}}});
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg, NO_KEY);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('errors when the account has no API key at all', async function() {
    const {payload: p, output} = await run(ips, null, {creds: {acc: {}}});
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg, NO_KEY);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('errors when no account is selected, without a request',
      async function() {
        const flow = makeFlow('home');
        delete flow[1].account;
        const {payload: p, output} = await run(ips, null,
            {flow, creds: {n1: {apiKey: KEY}, acc: {apiKey: KEY}}});
        assert.strictEqual(output, 'done');
        assert.strictEqual(p.error, true);
        assert.strictEqual(p.errorMsg, NO_ACCOUNT);
        await settle();
        assert.strictEqual(outputs, 1, 'exactly one output');
      });

  it('errors on a blank domain without a request', async function() {
    const {payload: p} = await run(ips, null, {domain: '  '});
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg,
        'domain is not set: enter the DreamHost domain on this node');
    assert.deepStrictEqual(p.tasks, []);
  });

  it('reports a 2xx reply without a task ID', async function() {
    list([rec('AAAA', '2001:db8::2')]);
    api().post(DNS).reply(202, {status: 'scheduled'});
    put('AAAA', '2001:db8::2', V6, 't2');
    const {payload: p} = await run(ips);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.errorMsg,
        'create A record: DreamHost returned no task ID');
    assert.strictEqual(p.updatedIPv4, false);
    assert.strictEqual(p.updatedIPv6, true);
    assert.deepStrictEqual(p.tasks, [task('t2', 'AAAA', V6)]);
  });

  it('sends a run with nothing to change to done', async function() {
    list([rec('A', V4), rec('AAAA', V6)]);
    const {payload: p, output} = await run(ips);
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.pending, false);
    assert.strictEqual(p.updateErrorMsg, '');
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('sends a run with a scheduled task to pending', async function() {
    list([rec('AAAA', V6)]);
    post('A', V4, 't1');
    const {payload: p, output} = await run(ips);
    assert.strictEqual(output, 'pending');
    assert.strictEqual(p.pending, true);
    assert.strictEqual(p.checks, 0);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('sends a mixed run to pending with the error', async function() {
    list([rec('AAAA', '2001:db8::2')]);
    api().post(DNS).reply(403, {code: 'forbidden', message: 'no'});
    put('AAAA', '2001:db8::2', V6, 't2');
    const {payload: p, output} = await run(ips);
    assert.strictEqual(output, 'pending');
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.updateErrorMsg, p.errorMsg);
    assert.ok(p.updateErrorMsg.startsWith('create A record: 403 forbidden'));
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('ignores topic status and runs an update', async function() {
    list([rec('A', V4), rec('AAAA', V6)]);
    const {output} = await run(ips, null, {topic: 'status'});
    assert.strictEqual(output, 'done');
  });

  it('trims the API key it sends and redacts', async function() {
    const logged = [];
    api().get(DNS).query(true).replyWithError('boom ' + KEY);
    const {payload: p} = await run(ips, capture(logged),
        {creds: {acc: {apiKey: '  ' + KEY + ' '}}});
    assert.ok(p.errorMsg.startsWith('list records: '));
    assert.ok(!JSON.stringify(p).includes(KEY));
    assert.ok(logged.length > 0);
    assert.ok(!logged.some((l) => l.includes(KEY)));
  });

  it('redacts the API key from a network error on list', async function() {
    const logged = [];
    api().get(DNS).query(true).replyWithError('boom ' + KEY);
    const {payload: p} = await run(ips, capture(logged));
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
    const {payload: p} = await run(ips, capture(logged));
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
});
