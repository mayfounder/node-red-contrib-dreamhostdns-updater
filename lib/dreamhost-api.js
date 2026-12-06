const {redact} = require('./redact');

const BASE_URL = 'https://api.dreamhost.com';
const DEFAULT_TIMEOUT = 30000;

/** Error returned by the DreamHost API or the transport underneath it */
class DreamHostError extends Error {
  /**
   * Creates the error
   * @param {string} message - human readable message
   * @param {object} [details] - error details
   * @param {number} [details.status] - HTTP status
   * @param {string} [details.code] - DreamHost error code
   * @param {string} [details.correlationId] - DreamHost correlation id
   * @param {number} [details.retryAfter] - seconds to wait before retrying
   */
  constructor(message, {status, code, correlationId, retryAfter} = {}) {
    super(message);
    this.name = 'DreamHostError';
    this.status = status;
    this.code = code;
    this.correlationId = correlationId;
    this.retryAfter = retryAfter;
  }
}

/**
 * Parses a Retry-After header value
 * @param {string|null} value - header value
 * @return {number|undefined} whole seconds to wait, if parseable
 */
function parseRetryAfter(value) {
  if (value === null || value === undefined) {
    return undefined;
  }
  const text = String(value).trim();
  if (/^\d+$/.test(text)) {
    return parseInt(text, 10);
  }
  const when = Date.parse(text);
  if (Number.isNaN(when)) {
    return undefined;
  }
  return Math.max(0, Math.round((when - Date.now()) / 1000));
}

/**
 * Turns a transport failure into a DreamHostError
 * @param {Error} err - error thrown by fetch or while reading the body
 * @param {number} timeout - configured timeout in ms
 * @param {string} apiKey - key to mask in the message
 * @return {DreamHostError} error without the API key in its message
 */
function transportError(err, timeout, apiKey) {
  if (err && err.name === 'TimeoutError') {
    return new DreamHostError(`request timed out after ${timeout} ms`);
  }
  const reason = err && err.cause && err.cause.message || err &&
    err.message || String(err);
  return new DreamHostError(redact(reason, apiKey));
}

/**
 * Formats the details and required permissions of an error body
 * @param {object} info - parsed error body
 * @return {string} text to append to the message, '' if there is none
 */
function errorExtras(info) {
  let text = '';
  if (Array.isArray(info.details)) {
    for (const d of info.details) {
      if (d && typeof d === 'object' && d.message) {
        text += ` (${d.field ? d.field + ': ' : ''}${d.message})`;
      }
    }
  }
  if (Array.isArray(info.requiredPermissions) &&
      info.requiredPermissions.length > 0) {
    text += ` (requires ${info.requiredPermissions.join(', ')})`;
  }
  return text;
}

/**
 * Creates a DreamHost v1 API client
 * @param {object} options - client options
 * @param {string} options.apiKey - DreamHost API key
 * @param {number} [options.timeout=30000] - request timeout in ms
 * @return {object} client
 */
function createClient({apiKey, timeout = DEFAULT_TIMEOUT}) {
  /**
   * Sends a request and returns the parsed JSON body
   * @param {string} method - HTTP method
   * @param {string} path - path and query string
   * @param {object} [body] - JSON request body
   * @return {Promise<object>} parsed body, {} if empty or invalid
   */
  async function request(method, path, body) {
    const headers = {
      'Authorization': 'Bearer ' + apiKey,
      'Accept': 'application/json',
    };
    const init = {method, headers, signal: AbortSignal.timeout(timeout)};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    let text;
    try {
      res = await fetch(BASE_URL + path, init);
      text = await res.text();
    } catch (err) {
      throw transportError(err, timeout, apiKey);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!res.ok) {
      const info = parsed && typeof parsed === 'object' ? parsed : {};
      const message = redact(
          (info.message || res.statusText) + errorExtras(info), apiKey);
      throw new DreamHostError(message, {
        status: res.status,
        code: info.code,
        correlationId: info.correlationId,
        retryAfter: parseRetryAfter(res.headers.get('retry-after')),
      });
    }
    return parsed === undefined || parsed === null ? {} : parsed;
  }

  /**
   * Builds the DNS path of a domain
   * @param {string} domain - domain name
   * @return {string} path
   */
  function dnsPath(domain) {
    return '/v1/dns/' + encodeURIComponent(domain);
  }

  return {
    /**
     * Lists A and AAAA records of a name
     * @param {string} domain - domain name
     * @param {string} name - record name
     * @return {Promise<object[]>} records
     */
    async listRecords(domain, name) {
      // DreamHost takes arrays as comma separated values, so the comma
      // between the types must stay literal (not %2C).
      const query = '?name=' + encodeURIComponent(name) + '&type=A,AAAA';
      const body = await request('GET', dnsPath(domain) + query);
      return Array.isArray(body.data) ? body.data : [];
    },

    /**
     * Creates a record
     * @param {string} domain - domain name
     * @param {object} record - new record
     * @param {string} record.name - record name
     * @param {string} record.type - 'A' or 'AAAA'
     * @param {string} record.ip - IP address
     * @return {Promise<object>} task
     */
    createRecord(domain, {name, type, ip}) {
      return request('POST', dnsPath(domain), {
        records: [{name, type, fields: {ip}}],
      });
    },

    /**
     * Updates a record to a new IP
     * @param {string} domain - domain name
     * @param {object} current - existing record
     * @param {string} current.name - record name
     * @param {string} current.type - 'A' or 'AAAA'
     * @param {string} current.value - current IP address
     * @param {string} ip - new IP address
     * @return {Promise<object>} task
     */
    updateRecord(domain, {name, type, value}, ip) {
      return request('PUT', dnsPath(domain), {
        currentRecord: {name, type, value},
        newRecord: {name, type, fields: {ip}},
      });
    },

    /**
     * Fetches a task
     * @param {string} taskId - task id
     * @return {Promise<object>} task
     */
    getTask(taskId) {
      return request('GET', '/v1/tasks/' + encodeURIComponent(taskId));
    },
  };
}

module.exports = {createClient, DreamHostError};
