const assert = require('node:assert');
const {badge, updaterBadge} = require('../lib/reply');

const task = (type, status) => ({taskId: 't-' + type, type, status});

describe('status badges', function() {
  it('updater shows a blue dot naming one scheduled record', function() {
    assert.deepStrictEqual(updaterBadge({
      pending: true, error: false, tasks: [task('A', 'scheduled')],
    }), {fill: 'blue', shape: 'dot', text: 'A change scheduled'});
  });

  it('updater names both records in order when both are scheduled',
      function() {
        assert.deepStrictEqual(updaterBadge({
          pending: true, error: false,
          tasks: [task('AAAA', 'scheduled'), task('A', 'scheduled')],
        }), {fill: 'blue', shape: 'dot', text: 'A, AAAA changes scheduled'});
      });

  it('updater leaves out records that already finished', function() {
    assert.strictEqual(updaterBadge({
      pending: true, error: false,
      tasks: [task('A', 'success'), task('AAAA', 'scheduled')],
    }).text, 'AAAA change scheduled');
  });

  it('updater shows the error badge when a pending run has an error',
      function() {
        assert.deepStrictEqual(updaterBadge({
          pending: true, error: true,
          tasks: [task('A', 'failure'), task('AAAA', 'scheduled')],
        }), {fill: 'red', shape: 'ring', text: 'error'});
      });

  it('updater matches badge() when nothing is pending', function() {
    const payload = {pending: false, error: false, tasks: []};
    assert.deepStrictEqual(updaterBadge(payload), badge(payload));
    assert.strictEqual(updaterBadge(payload).text, 'no change');
  });

  it('status node keeps the yellow pending ring', function() {
    assert.deepStrictEqual(badge({
      pending: true, error: false, tasks: [task('A', 'scheduled')],
    }), {fill: 'yellow', shape: 'ring', text: 'pending (1)'});
  });
});
