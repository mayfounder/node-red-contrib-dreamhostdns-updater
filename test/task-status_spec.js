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

/**
 * Builds the test flow.
 * @param {*} [maxChecks] - configured give-up limit
 * @return {object[]} flow
 */
const makeFlow = (maxChecks = 3) => [
  {id: 'acc', type: 'dreamhost-account', name: 'test account'},
  {
    id: 'n1',
    type: 'Dreamhost DNS Task Status',
    account: 'acc',
    maxChecks,
    wires: [['done'], ['pending']],
  },
  {id: 'done', type: 'helper'},
  {id: 'pending', type: 'helper'},
];
const credentials = {acc: {apiKey: KEY}};

const task = (taskId, type, ip, status = 'scheduled') =>
  ({taskId, type, name: 'home', ip, status});

/**
 * Mocks a task lookup.
 * @param {string} taskId - task id
 * @param {string} status - status to return
 * @return {object} interceptor
 */
const getTask = (taskId, status) =>
  nock(API).matchHeader('authorization', 'Bearer ' + KEY)
      .get('/v1/tasks/' + taskId).reply(200, {status});

/**
 * Builds an incoming message payload like the updater's reply.
 * @param {object[]} tasks - tasks
 * @param {object} [extra] - fields to add
 * @return {object} payload
 */
const incoming = (tasks, extra) => Object.assign({
  error: false, errorMsg: '', updateErrorMsg: '', pending: true,
  updatedIPv4: true, updatedIPv6: false, checks: 0,
  publicIPv4: V4, publicIPv6: V6, tasks,
}, extra);

let outputs = 0;
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * Loads the flow, injects a message and resolves with the output.
 * @param {*} payload - msg.payload to inject
 * @param {function} [setup] - called with the n1 node before injecting
 * @param {object} [opts] - {maxChecks, creds}
 * @return {Promise<{payload: object, output: string}>}
 */
async function run(payload, setup, opts = {}) {
  outputs = 0;
  await helper.load(dhNode, makeFlow(opts.maxChecks),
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
  n1.receive({payload});
  return out;
}

describe('Dreamhost DNS Task Status', function() {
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

  it('sends a finished task to done', async function() {
    getTask('t1', 'success');
    const {payload: p, output} = await run(
        incoming([task('t1', 'A', V4)], {updatedIPv4: true}));
    await settle();
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, false);
    assert.strictEqual(p.pending, false);
    assert.strictEqual(p.gaveUp, false);
    assert.strictEqual(p.checks, 1);
    assert.strictEqual(p.publicIPv4, V4);
    assert.strictEqual(p.updatedIPv4, true);
    assert.strictEqual(p.tasks[0].status, 'success');
    assert.strictEqual(outputs, 1);
  });

  it('sends a still scheduled task to pending', async function() {
    getTask('t1', 'scheduled');
    const {payload: p, output} =
      await run(incoming([task('t1', 'A', V4)], {checks: 0}));
    assert.strictEqual(output, 'pending');
    assert.strictEqual(p.checks, 1);
    assert.strictEqual(p.gaveUp, false);
    assert.strictEqual(p.pending, true);
  });

  it('gives up at the limit', async function() {
    getTask('t1', 'scheduled');
    let last;
    const {payload: p, output} = await run(
        incoming([task('t1', 'A', V4)], {checks: 2}),
        (n1) => {
          const orig = n1.status.bind(n1);
          n1.status = (s) => {
            last = s;
            return orig(s);
          };
        });
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.gaveUp, true);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.pending, true);
    assert.strictEqual(p.errorMsg, 'gave up after 3 checks: A record home ' +
      'task t1 is still scheduled');
    assert.strictEqual(last.text, 'gave up');
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('does not give up one check before the limit', async function() {
    getTask('t1', 'scheduled');
    const {payload: p, output} =
      await run(incoming([task('t1', 'A', V4)], {checks: 1}));
    assert.strictEqual(output, 'pending');
    assert.strictEqual(p.gaveUp, false);
  });

  it('gives up with the check error at the limit', async function() {
    nock(API).matchHeader('authorization', 'Bearer ' + KEY)
        .get('/v1/tasks/t1').reply(429, {code: 'rate_limited',
          message: 'slow down'}, {'Retry-After': '30'});
    const {payload: p, output} =
      await run(incoming([task('t1', 'A', V4)], {checks: 2}));
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.gaveUp, true);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.retryAfter, 30);
    assert.ok(p.errorMsg.includes('check task t1: 429 '), p.errorMsg);
    assert.ok(p.errorMsg.includes('gave up after 3 checks'), p.errorMsg);
  });

  it('keeps the task pending when a check fails under the limit',
      async function() {
        nock(API).matchHeader('authorization', 'Bearer ' + KEY)
            .get('/v1/tasks/t1').reply(429, {code: 'rate_limited',
              message: 'slow down'}, {'Retry-After': '30'});
        const {payload: p, output} =
          await run(incoming([task('t1', 'A', V4)], {checks: 0}));
        assert.strictEqual(output, 'pending');
        assert.strictEqual(p.error, true);
        assert.strictEqual(p.gaveUp, false);
        assert.strictEqual(p.tasks[0].status, 'scheduled');
      });

  it('reports a failed task on done', async function() {
    getTask('t1', 'failure');
    const {payload: p, output} =
      await run(incoming([task('t1', 'A', V4)]));
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.includes(
        'A record home task t1 ended with status failure'), p.errorMsg);
  });

  it('carries the update run error to done', async function() {
    getTask('t2', 'success');
    const msg = 'create A record: 403 forbidden: no';
    const {payload: p, output} = await run(incoming(
        [task('t2', 'AAAA', V6)],
        {error: true, errorMsg: msg, updateErrorMsg: msg}));
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.error, true);
    assert.ok(p.errorMsg.startsWith(msg), p.errorMsg);
  });

  it('does not re-fetch finished tasks', async function() {
    const {payload: p, output} = await run(incoming(
        [task('t1', 'A', V4, 'success')], {checks: 4}));
    assert.strictEqual(output, 'done');
    assert.strictEqual(p.checks, 5);
    assert.strictEqual(p.gaveUp, false);
  });

  for (const bad of ['x', {tasks: []}, {}]) {
    it('reports no tasks for ' + JSON.stringify(bad), async function() {
      const {payload: p, output} = await run(bad);
      assert.strictEqual(output, 'done');
      assert.strictEqual(p.errorMsg, 'no tasks to check');
      assert.strictEqual(p.pending, false);
      await settle();
      assert.strictEqual(outputs, 1, 'exactly one output');
    });
  }

  it('sends a config error to done even with scheduled tasks',
      async function() {
        const {payload: p, output} = await run(
            incoming([task('t1', 'A', V4)]), null, {creds: {acc: {}}});
        assert.strictEqual(output, 'done');
        assert.strictEqual(p.errorMsg, NO_KEY);
        assert.strictEqual(p.pending, false);
        assert.strictEqual(p.gaveUp, false);
        await settle();
        assert.strictEqual(outputs, 1, 'exactly one output');
      });

  it('errors on a scheduled task without taskId', async function() {
    const {payload: p, output} = await run(incoming([{type: 'A',
      name: 'home', ip: V4, status: 'scheduled'}], {checks: 0}));
    assert.strictEqual(output, 'done');
    assert.ok(p.errorMsg.includes(
        'check task: scheduled task has no taskId'), p.errorMsg);
    assert.strictEqual(p.error, true);
    assert.strictEqual(p.gaveUp, false);
    assert.strictEqual(p.pending, false);
    await settle();
    assert.strictEqual(outputs, 1, 'exactly one output');
  });

  it('sends no account to done even with scheduled tasks',
      async function() {
        const flow = makeFlow();
        delete flow[1].account;
        outputs = 0;
        await helper.load(dhNode, flow, credentials);
        const n1 = helper.getNode('n1');
        const out = new Promise((resolve) => {
          for (const name of ['done', 'pending']) {
            helper.getNode(name).on('input', (m) => {
              outputs++;
              resolve({payload: m.payload, output: name});
            });
          }
        });
        n1.receive({payload: incoming([task('t1', 'A', V4)])});
        const {payload: p, output} = await out;
        await settle();
        assert.strictEqual(output, 'done');
        assert.strictEqual(p.errorMsg, NO_ACCOUNT);
        assert.strictEqual(outputs, 1, 'exactly one output');
      });

  it('uses 10 checks when maxChecks is invalid', async function() {
    getTask('t1', 'scheduled');
    const first = await run(incoming([task('t1', 'A', V4)], {checks: 8}),
        null, {maxChecks: 'abc'});
    assert.strictEqual(first.output, 'pending');
    await helper.unload();
    getTask('t1', 'scheduled');
    const second = await run(incoming([task('t1', 'A', V4)], {checks: 9}),
        null, {maxChecks: 'abc'});
    assert.strictEqual(second.output, 'done');
    assert.strictEqual(second.payload.gaveUp, true);
  });

  it('redacts the API key from a network error on a check',
      async function() {
        nock(API).get('/v1/tasks/t1').replyWithError('boom ' + KEY);
        const logged = [];
        const {payload: p} = await run(incoming([task('t1', 'A', V4)]),
            (n1) => {
              for (const m of ['log', 'debug', 'trace', 'warn', 'error']) {
                n1[m] = (...args) => logged.push(args.map(String).join(' '));
              }
            });
        assert.ok(!JSON.stringify(p).includes(KEY));
        assert.ok(logged.length > 0);
        assert.ok(!logged.join('\n').includes(KEY));
      });
});
