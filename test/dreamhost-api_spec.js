const assert = require('node:assert');
const nock = require('nock').default;
const {createClient, DreamHostError} = require('../lib/dreamhost-api');

const BASE = 'https://api.dreamhost.com';
const KEY = 'TESTKEY123';

/**
 * Creates a nock scope that requires the test API key
 * @return {object} nock scope
 */
function api() {
  return nock(BASE, {
    reqheaders: {authorization: 'Bearer ' + KEY},
  });
}

/**
 * Awaits a promise expected to reject
 * @param {Promise} promise - promise under test
 * @return {Promise<Error>} the rejection reason
 */
async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new assert.AssertionError({message: 'expected rejection'});
}

describe('DreamHost v1 API client', function() {
  let client;

  before(function() {
    nock.disableNetConnect();
  });

  beforeEach(function() {
    client = createClient({apiKey: KEY});
  });

  afterEach(function() {
    nock.cleanAll();
  });

  after(function() {
    nock.enableNetConnect();
  });

  it('lists records for a name', async function() {
    const data = [{name: '@', type: 'A', value: '1.2.3.4'}];
    api().get('/v1/dns/example.com')
        .query({name: '@', type: 'A,AAAA'})
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(200, {data});
    assert.deepStrictEqual(await client.listRecords('example.com', '@'), data);
  });

  it('sends the type filter with a literal comma', async function() {
    let seen;
    api().get((uri) => {
      seen = uri;
      return uri.startsWith('/v1/dns/example.com?');
    }).reply(200, {data: []});
    await client.listRecords('example.com', '@');
    assert.ok(seen.includes('type=A,AAAA'), seen);
    assert.ok(seen.includes('name=%40'), seen);
  });

  it('lists no records when data is missing', async function() {
    api().get('/v1/dns/example.com')
        .query({name: '@', type: 'A,AAAA'})
        .reply(200, {});
    assert.deepStrictEqual(await client.listRecords('example.com', '@'), []);
  });

  it('creates a record', async function() {
    api().post('/v1/dns/example.com', {
      records: [{name: 'home', type: 'A', fields: {ip: '1.2.3.4'}}],
    })
        .matchHeader('authorization', 'Bearer ' + KEY)
        .matchHeader('content-type', 'application/json')
        .reply(202, {taskId: '1', status: 'scheduled'});
    const task = await client.createRecord('example.com',
        {name: 'home', type: 'A', ip: '1.2.3.4'});
    assert.deepStrictEqual(task, {taskId: '1', status: 'scheduled'});
  });

  it('updates a record', async function() {
    api().put('/v1/dns/example.com', {
      currentRecord: {name: 'home', type: 'A', value: '1.1.1.1'},
      newRecord: {name: 'home', type: 'A', fields: {ip: '2.2.2.2'}},
    })
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(202, {taskId: '2', status: 'scheduled'});
    const task = await client.updateRecord('example.com',
        {name: 'home', type: 'A', value: '1.1.1.1'}, '2.2.2.2');
    assert.deepStrictEqual(task, {taskId: '2', status: 'scheduled'});
  });

  it('url-encodes the task id', async function() {
    api().get('/v1/tasks/a%2Fb')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(200, {taskId: 'a/b', status: 'success'});
    assert.deepStrictEqual(await client.getTask('a/b'),
        {taskId: 'a/b', status: 'success'});
  });

  it('resolves {} for an empty 2xx body', async function() {
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(200, '');
    assert.deepStrictEqual(await client.getTask('1'), {});
  });

  it('rejects with the API error fields', async function() {
    api().post('/v1/dns/example.com')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(409, {
          code: 'dns_record_already_exists',
          message: 'exists',
          correlationId: 'c1',
        });
    const err = await rejection(client.createRecord('example.com',
        {name: 'home', type: 'A', ip: '1.2.3.4'}));
    assert.ok(err instanceof DreamHostError);
    assert.strictEqual(err.name, 'DreamHostError');
    assert.strictEqual(err.status, 409);
    assert.strictEqual(err.code, 'dns_record_already_exists');
    assert.strictEqual(err.correlationId, 'c1');
    assert.strictEqual(err.message, 'exists');
  });

  it('reads Retry-After seconds', async function() {
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(429, {code: 'rate_limited', message: 'slow'},
            {'Retry-After': '30'});
    const err = await rejection(client.getTask('1'));
    assert.strictEqual(err.status, 429);
    assert.strictEqual(err.retryAfter, 30);
  });

  it('reads a Retry-After HTTP date', async function() {
    const date = new Date(Date.now() + 60000).toUTCString();
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(503, {}, {'Retry-After': date});
    const err = await rejection(client.getTask('1'));
    assert.ok(err.retryAfter >= 58 && err.retryAfter <= 60, err.retryAfter);
  });

  it('copes with a non-JSON error body', async function() {
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(502, '<html>bad gateway</html>');
    const err = await rejection(client.getTask('1'));
    assert.ok(err instanceof DreamHostError);
    assert.strictEqual(err.status, 502);
    assert.strictEqual(err.code, undefined);
  });

  it('wraps network errors without leaking the key', async function() {
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .replyWithError('boom');
    const err = await rejection(client.getTask('1'));
    assert.ok(err instanceof DreamHostError);
    assert.strictEqual(err.status, undefined);
    assert.ok(err.message.includes('boom'), err.message);
    assert.ok(!err.message.includes(KEY));
  });

  it('reports timeouts', async function() {
    const slow = createClient({apiKey: KEY, timeout: 50});
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(async () => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          return [200, {}];
        });
    const err = await rejection(slow.getTask('1'));
    assert.ok(err instanceof DreamHostError);
    assert.strictEqual(err.message, 'request timed out after 50 ms');
    assert.ok(!err.message.includes(KEY));
  });

  it('redacts the key from header validation errors', async function() {
    const bad = createClient({apiKey: 'SECRET\nKEY'});
    const err = await rejection(bad.listRecords('example.com', 'home'));
    assert.ok(err instanceof DreamHostError);
    assert.ok(!err.message.includes('SECRET\nKEY'), err.message);
  });

  it('appends error details and required permissions', async function() {
    api().get('/v1/tasks/1')
        .reply(403, {
          code: 'invalid_parameter',
          message: 'Invalid request parameters.',
          correlationId: 'c2',
          details: [
            {field: 'type', code: 'invalid_value',
              message: 'must be one of A, AAAA ' + KEY},
            {code: 'duplicate', message: 'duplicate input'},
          ],
          requiredPermissions: ['dns:write'],
        });
    const err = await rejection(client.getTask('1'));
    assert.strictEqual(err.message,
        'Invalid request parameters. (type: must be one of A, AAAA ***) ' +
        '(duplicate input) (requires dns:write)');
  });

  it('redacts the key from API error messages', async function() {
    api().get('/v1/tasks/1')
        .matchHeader('authorization', 'Bearer ' + KEY)
        .reply(401, {code: 'bad_key', message: 'invalid key ' + KEY});
    const err = await rejection(client.getTask('1'));
    assert.strictEqual(err.message, 'invalid key ***');
  });
});
