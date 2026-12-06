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

// Updater output 1 (pending) goes straight to the status node.
const flow = [
  {id: 'acc', type: 'dreamhost-account', name: 'test account'},
  {
    id: 'up', type: 'Dreamhost DNS Updater', account: 'acc',
    domain: 'example.com', subdomain: 'home',
    wires: [['done'], ['st']],
  },
  {
    id: 'st', type: 'Dreamhost DNS Task Status', account: 'acc',
    maxChecks: 3, wires: [['done'], ['pending']],
  },
  {id: 'done', type: 'helper'},
  {id: 'pending', type: 'helper'},
];

const api = () => nock(API).matchHeader('authorization', 'Bearer ' + KEY);
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('updater and status node together', function() {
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

  it('ends a mixed run with one done message carrying both results',
      async function() {
        api().get(DNS).query({name: 'home', type: 'A,AAAA'}).reply(200, {
          data: [{name: 'home', type: 'AAAA', value: '2001:db8::2',
            isProtected: false}],
        });
        api().post(DNS).reply(403, {code: 'forbidden', message: 'no'});
        api().put(DNS, {
          currentRecord: {name: 'home', type: 'AAAA', value: '2001:db8::2'},
          newRecord: {name: 'home', type: 'AAAA', fields: {ip: V6}},
        }).reply(202, {taskId: 't2', status: 'scheduled'});
        api().get('/v1/tasks/t2').reply(200, {status: 'success'});

        await helper.load(dhNode, flow, {acc: {apiKey: KEY}});
        const doneMsgs = [];
        const pendingMsgs = [];
        helper.getNode('done').on('input', (m) => doneMsgs.push(m));
        helper.getNode('pending').on('input', (m) => pendingMsgs.push(m));
        helper.getNode('up').receive(
            {payload: {publicIPv4: V4, publicIPv6: V6}});
        await settle();

        assert.strictEqual(doneMsgs.length, 1, 'exactly one done message');
        assert.strictEqual(pendingMsgs.length, 0);
        const p = doneMsgs[0].payload;
        assert.strictEqual(p.error, true);
        assert.ok(p.errorMsg.startsWith('create A record: 403 forbidden'),
            p.errorMsg);
        assert.strictEqual(p.tasks[0].status, 'success');
        assert.ok(!JSON.stringify(p).includes(KEY));
      });
});
