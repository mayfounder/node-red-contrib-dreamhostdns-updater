const assert = require('assert');
const nock = require('nock').default;
const helper = require('node-red-node-test-helper');
const dhNode = require('../index.js');

helper.init(require.resolve('node-red'));

const API = 'https://api.dreamhost.com';
const KEY = 'TESTKEY123';
const V4 = '203.0.113.7';
const V6 = '2001:db8::1';
const V6_UP = '2001:DB8::1';
const FQDN = 'home.example.com';

const flow = [
  {
    id: 'n1',
    type: 'Dreamhost DNS Updater',
    domain: 'example.com',
    subdomain: 'home',
    wires: [['n2']],
  },
  {id: 'n2', type: 'helper'},
];
const credentials = {n1: {apiKey: KEY}};

const rec = (type, value, extra) => Object.assign({
  record: FQDN,
  zone: 'example.com',
  type,
  value,
  editable: '1',
  comment: '',
  account_id: '1',
}, extra);

const errorBody = {
  result: 'error',
  data: 'invalid_api_key',
  reason: 'The API key you provided does not exist.',
};

/**
 * Registers a nock interceptor for one DreamHost API command.
 * @param {string} cmd - API command
 * @param {object} fields - exact query fields that must match
 * @param {object} body - JSON response body
 */
function mock(cmd, fields, body) {
  nock(API).get('/').query((q) => q.cmd === cmd && q.key === KEY &&
    Object.entries(fields || {}).every(([k, v]) => q[k] === v))
      .reply(200, body);
}
const list = (records) =>
  mock('dns-list_records', {}, {result: 'success', data: records});
const ok = {result: 'success', data: 'record_added'};

/**
 * Loads the flow, injects a payload and resolves with the output payload.
 * @param {object} payload - msg.payload to inject
 * @param {function} [setup] - called with the n1 node before injecting
 * @return {Promise<object>}
 */
async function run(payload, setup) {
  await helper.load(dhNode, flow, credentials);
  const n1 = helper.getNode('n1');
  const n2 = helper.getNode('n2');
  if (setup) setup(n1);
  const out = new Promise((resolve) =>
    n2.on('input', (m) => resolve(m.payload)));
  n1.receive({payload});
  return out;
}
const ips = {publicIPv4: V4, publicIPv6: V6};

describe('Dreamhost DNS Updater', function() {
  before(function() {
    nock.disableNetConnect();
  });
  afterEach(async function() {
    await helper.unload();
    nock.cleanAll();
    await helper.stopServer();
  });
  after(function() {
    nock.enableNetConnect();
  });

  it('loads with its config', async function() {
    await helper.load(dhNode, flow, credentials);
    assert.strictEqual(helper.getNode('n1').record, FQDN);
  });

  it('adds a missing A record', async function() {
    list([rec('AAAA', V6_UP)]);
    mock('dns-add_record', {
      record: FQDN, type: 'A', value: V4, comment: FQDN + ' IPv4',
    }, ok);
    const p = await run(ips);
    assert.deepStrictEqual(p, {
      error: false, errorMsg: '', updatedIPv4: true, updatedIPv6: false,
    });
    assert.ok(nock.isDone());
  });

  it('replaces a changed A record', async function() {
    list([rec('A', '198.51.100.1'), rec('AAAA', V6_UP)]);
    mock('dns-remove_record', {
      record: FQDN, type: 'A', value: '198.51.100.1',
    }, {result: 'success', data: 'record_removed'});
    mock('dns-add_record', {record: FQDN, type: 'A', value: V4}, ok);
    const p = await run(ips);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.updatedIPv6, false);
    assert.ok(nock.isDone());
  });

  it('does nothing when records match', async function() {
    list([rec('A', V4), rec('AAAA', V6_UP)]);
    const p = await run(ips);
    assert.deepStrictEqual(p, {
      error: false, errorMsg: '', updatedIPv4: false, updatedIPv6: false,
    });
    assert.ok(nock.isDone());
  });

  it('adds a missing AAAA record upper-cased', async function() {
    list([rec('A', V4)]);
    mock('dns-add_record', {
      record: FQDN, type: 'AAAA', value: V6_UP, comment: FQDN + ' IPv6',
    }, ok);
    const p = await run(ips);
    assert.strictEqual(p.updatedIPv6, true);
    assert.ok(nock.isDone());
  });

  it('updates both A and AAAA', async function() {
    list([rec('A', '198.51.100.1'), rec('AAAA', '2001:DB8::2')]);
    mock('dns-remove_record', {
      record: FQDN, type: 'A', value: '198.51.100.1',
    }, {result: 'success', data: 'record_removed'});
    mock('dns-remove_record', {
      record: FQDN, type: 'AAAA', value: '2001:DB8::2',
    }, {result: 'success', data: 'record_removed'});
    mock('dns-add_record', {record: FQDN, type: 'A', value: V4}, ok);
    mock('dns-add_record', {record: FQDN, type: 'AAAA', value: V6_UP}, ok);
    const p = await run(ips);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.updatedIPv6, true);
    assert.ok(nock.isDone());
  });

  it('ignores records it does not own', async function() {
    list([
      rec('A', '198.51.100.1', {zone: 'other.com'}),
      rec('AAAA', '2001:DB8::2', {zone: 'other.com'}),
      rec('A', '198.51.100.2', {editable: '0'}),
      rec('AAAA', '2001:DB8::3', {editable: '0'}),
    ]);
    mock('dns-add_record', {record: FQDN, type: 'A', value: V4}, ok);
    mock('dns-add_record', {record: FQDN, type: 'AAAA', value: V6_UP}, ok);
    const p = await run(ips);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.updatedIPv6, true);
    assert.ok(nock.isDone());
  });

  it('reports a list_records API error', async function() {
    mock('dns-list_records', {}, errorBody);
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.startsWith(
        'Error Connecting to Dreamhost in list_records'));
    assert.ok(nock.isDone());
  });

  it('reports an add_record API error', async function() {
    list([rec('AAAA', V6_UP)]);
    mock('dns-add_record', {record: FQDN, type: 'A', value: V4}, errorBody);
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.updatedIPv4, false);
    assert.ok(nock.isDone());
  });

  it('reports a remove_record API error', async function() {
    list([rec('A', '198.51.100.1'), rec('AAAA', V6_UP)]);
    mock('dns-remove_record', {
      record: FQDN, type: 'A', value: '198.51.100.1',
    }, errorBody);
    const p = await run(ips);
    assert.strictEqual(p.error, true);
    assert.ok(nock.isDone());
  });

  it('ignores an invalid IPv4 in the payload', async function() {
    list([rec('AAAA', V6_UP)]);
    const p = await run({
      publicIPv4: 'not-an-ip', publicIPv6: V6, ipLookupTimeout: 1,
    });
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.updatedIPv4, false);
    assert.ok(nock.isDone());
  });

  it('saves the comment on new records', async function() {
    list([
      rec('A', '198.51.100.1', {comment: FQDN + ' IPv4'}),
      rec('AAAA', V6_UP),
    ]);
    mock('dns-remove_record', {
      record: FQDN, type: 'A', value: '198.51.100.1',
    }, {result: 'success', data: 'record_removed'});
    mock('dns-add_record', {
      record: FQDN, type: 'A', value: V4, comment: FQDN + ' IPv4',
    }, ok);
    const p = await run(ips);
    assert.strictEqual(p.updatedIPv4, true);
    assert.ok(nock.isDone());
  });

  it('redacts the API key from list_records network errors',
      async function() {
        const logged = [];
        const collect = (...args) => logged.push(args.map(String).join(' '));
        nock(API).get('/').query((q) => q.cmd === 'dns-list_records')
            .replyWithError('boom');
        const p = await run(ips, (n1) => {
          for (const m of ['log', 'debug', 'trace', 'warn', 'error']) {
            n1[m] = collect;
          }
        });
        assert.strictEqual(p.error, true);
        assert.ok(p.errorMsg.startsWith(
            'Error Connecting to Dreamhost in list_records'));
        assert.ok(!p.errorMsg.includes(KEY));
        assert.ok(logged.length > 0);
        assert.ok(!logged.some((l) => l.includes(KEY)));
      });

  it('redacts the API key from add_record network errors',
      async function() {
        list([rec('AAAA', V6_UP)]);
        nock(API).get('/').query((q) => q.cmd === 'dns-add_record')
            .replyWithError('boom');
        const p = await run(ips);
        assert.strictEqual(p.error, true);
        assert.ok(!p.errorMsg.includes(KEY));
      });

  it('never logs the API key', async function() {
    const logged = [];
    const collect = (...args) => logged.push(args.map(String).join(' '));
    list([rec('A', '198.51.100.1'), rec('AAAA', V6_UP)]);
    mock('dns-remove_record', {
      record: FQDN, type: 'A', value: '198.51.100.1',
    }, {result: 'success', data: 'record_removed'});
    mock('dns-add_record', {record: FQDN, type: 'A', value: V4}, ok);
    await run(ips, (n1) => {
      for (const m of ['log', 'debug', 'trace', 'warn', 'error']) {
        n1[m] = collect;
      }
    });
    assert.ok(logged.length > 0);
    assert.ok(!logged.some((l) => l.includes(KEY)));
    assert.ok(nock.isDone());
  });

  it('public-ip exposes publicIpv4 and publicIpv6', async function() {
    const m = await import('public-ip');
    assert.strictEqual(typeof m.publicIpv4, 'function');
    assert.strictEqual(typeof m.publicIpv6, 'function');
  });
});
