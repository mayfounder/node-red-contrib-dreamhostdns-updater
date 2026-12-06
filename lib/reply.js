const {redact} = require('./redact');
const {isTaskPending, isTaskFailed} = require('./records');

/**
 * Describes a failed step for the errorMsg
 * @param {string} step - what the node was doing, e.g. 'list records'
 * @param {*} err - DreamHostError or any thrown value
 * @param {string} key - API key to mask
 * @return {{text: string, code: (string|undefined),
 *   retryAfter: (number|undefined)}} one error entry
 */
function describeError(step, err, key) {
  const message = err && err.message !== undefined ? err.message : err;
  if (!err || err.status === undefined) {
    return {text: redact(step + ': ' + redact(message, key), key)};
  }
  const head = [err.status, err.code].filter(Boolean).join(' ');
  const body = redact(message, key) || (err.code ? '' : 'HTTP ' + err.status);
  let text = step + ': ' + [head, body].filter(Boolean).join(': ');
  if (err.correlationId) {
    text += ' (correlation ' + err.correlationId + ')';
  }
  return {
    text: redact(text, key),
    code: err.code,
    retryAfter: err.retryAfter,
  };
}

/**
 * Builds the reply payload from the tasks and the errors collected
 * @param {object} base - fields kept as they are
 * (updatedIPv4/6, publicIPv4/6, checks)
 * @param {object[]} tasks - task entries
 * @param {object[]} errors - entries from describeError
 * @return {object} msg.payload
 */
function buildPayload(base, tasks, errors) {
  const all = errors.slice();
  for (const t of tasks) {
    if (isTaskFailed(t.status)) {
      all.push({text: `${t.type} record ${t.name} task ${t.taskId} ` +
        `ended with status ${t.status}`});
    }
  }
  const withCode = all.find((e) => e.code);
  const withRetry = all.find((e) => e.retryAfter !== undefined);
  return Object.assign({}, base, {
    error: all.length > 0,
    errorMsg: all.map((e) => e.text).join('; '),
    errorCode: withCode ? withCode.code : undefined,
    retryAfter: withRetry ? withRetry.retryAfter : undefined,
    pending: tasks.some((t) => isTaskPending(t.status)),
    tasks,
  });
}

/**
 * Picks the node status badge for a reply payload
 * @param {object} payload - reply payload
 * @return {{fill: string, shape: string, text: string}} node status
 */
function badge(payload) {
  if (payload.gaveUp === true) {
    return {fill: 'red', shape: 'ring', text: 'gave up'};
  }
  if (payload.error) {
    return {fill: 'red', shape: 'ring', text: 'error'};
  }
  if (payload.pending) {
    const n = payload.tasks.filter((t) => isTaskPending(t.status)).length;
    return {fill: 'yellow', shape: 'ring', text: `pending (${n})`};
  }
  const text = payload.tasks.length === 0 ? 'no change' : 'updated';
  return {fill: 'green', shape: 'dot', text};
}

/**
 * Builds the status badge of the updater. When the updater hands scheduled
 * changes to the status node without an error, it shows which records it
 * changed (blue dot); the status node confirms the outcome. Otherwise the
 * badge is the same as badge().
 * @param {object} payload - reply payload
 * @return {{fill: string, shape: string, text: string}} node status
 */
function updaterBadge(payload) {
  if (payload.error || !payload.pending) {
    return badge(payload);
  }
  const types = [...new Set(payload.tasks
      .filter((t) => isTaskPending(t.status))
      .map((t) => t.type))].sort();
  const text = `${types.join(', ')} change${types.length > 1 ? 's' : ''}` +
    ' scheduled';
  return {fill: 'blue', shape: 'dot', text};
}

module.exports = {describeError, buildPayload, badge, updaterBadge};
