const {redact} = require('../redact');
const {isTaskPending} = require('../records');
const {describeError, buildPayload} = require('../reply');
const {
  isObject, accountKey, clientFor, reply,
} = require('../node-common');

const DEFAULT_MAX_CHECKS = 10;

module.exports = function(RED) {
  /**
   * Node that checks the DreamHost tasks of an update run
   * @param {object} config - Node Red Config
   */
  function TaskStatusNode(config) {
    RED.nodes.createNode(this, config);
    this.account = config.account;
    const limit = Number(config.maxChecks);
    this.maxChecks = Number.isInteger(limit) && limit >= 1 ?
      limit : DEFAULT_MAX_CHECKS;
    const node = this;

    /**
     * Builds the reply for a message that cannot be checked
     * @param {*} incoming - msg.payload
     * @param {string} text - the error
     * @return {object} reply payload
     */
    function configError(incoming, text) {
      const kept = isObject(incoming) ? incoming : {};
      return Object.assign({}, kept, buildPayload({}, [], [{text}]), {
        tasks: Array.isArray(kept.tasks) ? kept.tasks : [],
        gaveUp: false,
      });
    }

    /**
     * Checks every pending task once
     * @param {object} incoming - previous reply payload
     * @param {object} client - DreamHost client
     * @param {string} key - API key to mask
     * @return {Promise<object>} reply payload
     */
    async function check(incoming, client, key) {
      const errors = [];
      if (typeof incoming.updateErrorMsg === 'string' &&
          incoming.updateErrorMsg !== '') {
        errors.push({text: incoming.updateErrorMsg});
      }
      const tasks = [];
      for (const entry of incoming.tasks) {
        const t = Object.assign({}, entry);
        tasks.push(t);
        if (!isTaskPending(t.status)) {
          continue;
        }
        if (!t.taskId) {
          errors.push({text: 'check task: scheduled task has no taskId'});
          continue;
        }
        try {
          const res = await client.getTask(t.taskId);
          t.status = res.status || 'unknown';
        } catch (err) {
          errors.push(describeError('check task ' + t.taskId, err, key));
        }
      }
      const checks = (Number(incoming.checks) || 0) + 1;
      const stuck = tasks.filter((t) => isTaskPending(t.status));
      const gaveUp = stuck.length > 0 && checks >= node.maxChecks;
      if (gaveUp) {
        for (const t of stuck) {
          errors.push({text: `gave up after ${checks} checks: ${t.type} ` +
            `record ${t.name} task ${t.taskId} is still scheduled`});
        }
      }
      return buildPayload(Object.assign({}, incoming, {checks, gaveUp}),
          tasks, errors);
    }

    node.on('input', async function(msg, send, done) {
      let payload;
      let key = '';
      try {
        const account = accountKey(RED, node.account);
        key = account.key;
        const incoming = msg.payload;
        if (account.error) {
          payload = configError(incoming, account.error);
        } else if (!isObject(incoming) || !Array.isArray(incoming.tasks) ||
            incoming.tasks.length === 0) {
          payload = configError(incoming, 'no tasks to check');
        } else {
          payload = await check(incoming, clientFor(key, incoming), key);
        }
      } catch (err) {
        payload = configError(msg.payload,
            redact('unexpected error: ' + redact(err, key), key));
      }
      reply(node, msg, payload, payload.pending && !payload.gaveUp ? 1 : 0,
          send, done, key);
    });
  }
  RED.nodes.registerType('Dreamhost DNS Task Status', TaskStatusNode);
};
