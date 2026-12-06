'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'examples',
    'dreamhost-dns-updater.json');

describe('example flow', function() {
  it('ships the two-node example flow', function() {
    const text = fs.readFileSync(file, 'utf8');
    const flow = JSON.parse(text);
    const ids = flow.map((n) => n.id);
    assert.strictEqual(new Set(ids).size, ids.length, 'ids are unique');
    assert.strictEqual(flow.length, 8);
    const byType = (t) => flow.filter((n) => n.type === t);
    const one = (t) => {
      assert.strictEqual(byType(t).length, 1, `one ${t} node`);
      return byType(t)[0];
    };
    assert.strictEqual(byType('switch').length, 1);
    assert.strictEqual(byType('change').length, 0);
    const account = one('dreamhost-account');
    const updater = one('Dreamhost DNS Updater');
    const status = one('Dreamhost DNS Task Status');
    const delay = one('delay');
    const inject = one('inject');
    const sw = one('switch');
    const debugs = byType('debug');
    assert.strictEqual(debugs.length, 2);
    const result = debugs.find((n) => n.name === 'result');
    const alert = debugs.find((n) => n.name === 'send alert here');
    assert.ok(result && alert);

    assert.strictEqual(updater.account, account.id);
    assert.strictEqual(status.account, account.id);

    for (const worker of [updater, status]) {
      assert.strictEqual(worker.wires.length, 2);
      assert.ok(worker.wires[0].includes(sw.id));
      assert.ok(worker.wires[0].includes(result.id));
      assert.deepStrictEqual(worker.wires[1], [delay.id]);
    }
    assert.deepStrictEqual(delay.wires, [[status.id]]);
    assert.strictEqual(delay.pauseType, 'delay');
    assert.strictEqual(delay.timeout, '2');
    assert.strictEqual(delay.timeoutUnits, 'minutes');
    assert.strictEqual(inject.repeat, '600');
    assert.strictEqual(inject.once, true);
    assert.strictEqual(inject.onceDelay, 5);
    assert.strictEqual(status.maxChecks, 10);
    assert.strictEqual(updater.domain, '');
    assert.strictEqual(updater.subdomain, '');
    assert.strictEqual(updater.ipVersion, 'both');
    assert.deepStrictEqual(inject.wires, [[updater.id]]);
    assert.strictEqual(sw.property, 'payload.error');
    assert.deepStrictEqual(sw.rules, [{t: 'true'}]);
    assert.deepStrictEqual(sw.wires, [[alert.id]]);

    // Only output 0 of the workers reaches the switch.
    for (const n of flow) {
      (n.wires || []).forEach((targets, index) => {
        if (targets.includes(sw.id)) {
          assert.strictEqual(index, 0, `${n.id} output ${index}`);
        }
      });
    }
    // No dangling wires.
    for (const n of flow) {
      for (const target of (n.wires || []).flat()) {
        assert.ok(ids.includes(target), `${n.id} wires to unknown ${target}`);
      }
    }
    for (const n of flow) {
      assert.ok(!('credentials' in n), `${n.id} carries credentials`);
    }
  });
});
