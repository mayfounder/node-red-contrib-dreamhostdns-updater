const assert = require('assert');
const {redact} = require('../lib/redact');
const {
  recordName,
  canonicalIp,
  planChange,
  TASK_PENDING,
  isTaskPending,
  isTaskFailed,
} = require('../lib/records');

describe('redact', function() {
  it('replaces the secret in strings', function() {
    assert.strictEqual(redact('x TESTKEY123 y', 'TESTKEY123'), 'x *** y');
  });
  it('uses the message of an Error', function() {
    assert.strictEqual(
        redact(new Error('bad TESTKEY123'), 'TESTKEY123'), 'bad ***');
  });
  it('serializes objects', function() {
    assert.strictEqual(
        redact({k: 'TESTKEY123'}, 'TESTKEY123'), '{"k":"***"}');
  });
  it('returns empty string for undefined and null', function() {
    assert.strictEqual(redact(undefined, 'K'), '');
    assert.strictEqual(redact(null, 'K'), '');
  });
  it('is a no-op without a secret', function() {
    assert.strictEqual(redact('abc', ''), 'abc');
    assert.strictEqual(redact('abc', undefined), 'abc');
  });
});

describe('recordName', function() {
  it('trims and maps empty to @', function() {
    assert.strictEqual(recordName(' home '), 'home');
    assert.strictEqual(recordName(''), '@');
    assert.strictEqual(recordName(undefined), '@');
    assert.strictEqual(recordName('@'), '@');
  });
});

describe('canonicalIp', function() {
  it('canonicalizes addresses', function() {
    assert.strictEqual(canonicalIp('2001:0DB8:0:0:0:0:0:1'), '2001:db8::1');
    assert.strictEqual(canonicalIp('203.0.113.7'), '203.0.113.7');
    assert.strictEqual(canonicalIp('nope'), null);
    assert.strictEqual(canonicalIp('fe80::1%eth0'), null);
  });
});

describe('planChange', function() {
  const a = (value, extra) =>
    Object.assign({name: 'home', type: 'A', value}, extra);
  it('returns none when the value matches', function() {
    assert.deepStrictEqual(
        planChange([a('203.0.113.7')], 'A', '203.0.113.7', 'home'),
        {action: 'none'});
  });
  it('matches IPv6 in another form', function() {
    const recs = [{name: 'home', type: 'AAAA', value: '2001:DB8:0:0:0:0:0:1'}];
    assert.deepStrictEqual(
        planChange(recs, 'AAAA', '2001:db8::1', 'home'), {action: 'none'});
  });
  it('updates the first unprotected record on mismatch', function() {
    const first = a('198.51.100.1');
    const res = planChange(
        [first, a('198.51.100.2')], 'A', '203.0.113.7', 'home');
    assert.strictEqual(res.action, 'update');
    assert.strictEqual(res.current, first);
  });
  it('never treats an invalid IP as a match', function() {
    const rec = {name: 'home', type: 'A', value: 'x'};
    const res = planChange([rec], 'A', 'nope', 'home');
    assert.strictEqual(res.action, 'update');
    assert.strictEqual(res.current, rec);
  });
  it('ignores records of another name', function() {
    const recs = [a('198.51.100.1', {name: 'other'})];
    assert.deepStrictEqual(
        planChange(recs, 'A', '203.0.113.7', 'home'), {action: 'create'});
  });
  it('matches the name case-insensitively', function() {
    const recs = [a('203.0.113.7', {name: 'HOME'})];
    assert.deepStrictEqual(
        planChange(recs, 'A', '203.0.113.7', 'home'), {action: 'none'});
  });
  it('reports protected records', function() {
    const recs = [a('1.1.1.1', {isProtected: true, managedBy: 'dreamhost'})];
    assert.deepStrictEqual(
        planChange(recs, 'A', '203.0.113.7', 'home'),
        {action: 'protected', managedBy: 'dreamhost'});
  });
  it('creates when no record of the type exists', function() {
    const recs = [{name: 'home', type: 'AAAA', value: '2001:db8::1'}];
    assert.deepStrictEqual(
        planChange(recs, 'A', '203.0.113.7', 'home'), {action: 'create'});
  });
  it('ignores a protected match when an unprotected record exists', function() {
    const free = a('198.51.100.1');
    const recs = [a('203.0.113.7', {isProtected: true}), free];
    const res = planChange(recs, 'A', '203.0.113.7', 'home');
    assert.strictEqual(res.action, 'update');
    assert.strictEqual(res.current, free);
  });
});

describe('task status', function() {
  it('detects pending', function() {
    assert.strictEqual(TASK_PENDING, 'scheduled');
    assert.strictEqual(isTaskPending('scheduled'), true);
    assert.strictEqual(isTaskPending('success'), false);
  });
  it('detects failure', function() {
    ['failure', 'died', 'killed', 'canceled', 'weird', undefined]
        .forEach((s) => assert.strictEqual(isTaskFailed(s), true, String(s)));
    ['scheduled', 'success']
        .forEach((s) => assert.strictEqual(isTaskFailed(s), false, s));
  });
});
