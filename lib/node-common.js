const {createClient} = require('./dreamhost-api');
const {redact} = require('./redact');
const {badge} = require('./reply');

const DEFAULT_API_TIMEOUT = 30000;
const NO_ACCOUNT = 'DreamHost account is not set: select a DreamHost ' +
  'account on this node';
const NO_KEY = 'API key is not set: enter a DreamHost v1 API key with ' +
  'dns:read and dns:write permissions';

/**
 * @param {*} value - any value
 * @return {boolean} true for a plain object
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Reads the API key from the selected account config node
 * @param {object} RED - Node-RED runtime
 * @param {string} accountId - id of the account config node
 * @return {{key: string, error: (string|undefined)}} trimmed key or error
 */
function accountKey(RED, accountId) {
  const account = accountId ? RED.nodes.getNode(accountId) : null;
  if (!account) {
    return {key: '', error: NO_ACCOUNT};
  }
  const key = String((account.credentials || {}).apiKey || '').trim();
  return key === '' ? {key: '', error: NO_KEY} : {key};
}

/**
 * @param {string} key - API key
 * @param {*} payload - msg.payload (may carry apiTimeout)
 * @return {object} DreamHost client
 */
function clientFor(key, payload) {
  const timeout = isObject(payload) && typeof payload.apiTimeout === 'number' &&
    payload.apiTimeout > 0 ? payload.apiTimeout : DEFAULT_API_TIMEOUT;
  return createClient({apiKey: key, timeout});
}

/**
 * Sends the reply on one output, sets the badge and finishes the message
 * @param {object} node - the node
 * @param {object} msg - message to send
 * @param {object} payload - reply payload
 * @param {number} output - 0 or 1
 * @param {function} send - send function
 * @param {function} done - done function
 * @param {string} key - API key to mask in logs
 * @param {function} [badgeFor=badge] - builds the status badge
 */
function reply(node, msg, payload, output, send, done, key,
    badgeFor = badge) {
  if (payload.error) {
    node.warn(redact(payload.errorMsg, key));
  }
  node.status(badgeFor(payload));
  msg.payload = payload;
  send(output === 1 ? [null, msg] : [msg, null]);
  done();
}

module.exports = {NO_ACCOUNT, NO_KEY, isObject, accountKey, clientFor, reply};
