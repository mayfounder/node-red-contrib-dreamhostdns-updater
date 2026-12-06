const {redact} = require('../redact');
const {
  recordName, canonicalIp, planChange,
} = require('../records');
const {describeError, buildPayload} = require('../reply');
const {
  isObject, accountKey, clientFor, reply,
} = require('../node-common');

const DEFAULT_IP_TIMEOUT = 10000;
const NO_DOMAIN = 'domain is not set: enter the DreamHost domain on this ' +
  'node';

module.exports = function(RED) {
  /**
   * Node that keeps DreamHost A/AAAA records in sync with the public IP
   * @param {object} config - Node Red Config
   */
  function DreamHostNode(config) {
    RED.nodes.createNode(this, config);
    this.domain = String(config.domain || '').trim();
    this.recordName = recordName(config.subdomain);
    this.account = config.account;
    const node = this;

    /**
     * Works out the IPs to publish, looking them up when not supplied
     * @param {object} payload - msg.payload as an object
     * @return {Promise<{v4: (string|null), v6: (string|null)}>} IPs
     */
    async function resolveIps(payload) {
      let v4 = canonicalIp(payload.publicIPv4);
      let v6 = canonicalIp(payload.publicIPv6);
      if (v4 !== null && v6 !== null) {
        return {v4, v6};
      }
      node.status({fill: 'yellow', shape: 'ring', text: 'resolving IP'});
      const {publicIpv4, publicIpv6} = await import('public-ip');
      const timeout = typeof payload.ipLookupTimeout === 'number' ?
        payload.ipLookupTimeout : DEFAULT_IP_TIMEOUT;
      const [r4, r6] = await Promise.allSettled([
        v4 === null ? publicIpv4({timeout}) : null,
        v6 === null ? publicIpv6({timeout}) : null,
      ]);
      v4 = v4 === null && r4.status === 'fulfilled' ?
        canonicalIp(r4.value) : v4;
      v6 = v6 === null && r6.status === 'fulfilled' ?
        canonicalIp(r6.value) : v6;
      return {v4, v6};
    }

    /**
     * Submits the change one IP family needs
     * @param {object} client - DreamHost client
     * @param {object[]} records - listed records
     * @param {string} type - 'A' or 'AAAA'
     * @param {string} ip - desired IP
     * @param {object} out - {tasks, errors}, updated in place
     * @param {string} key - API key to mask
     * @return {Promise<boolean>} true if a change was submitted
     */
    async function syncFamily(client, records, type, ip, out, key) {
      const plan = planChange(records, type, ip, node.recordName);
      if (plan.action === 'none') {
        return false;
      }
      if (plan.action === 'protected') {
        out.errors.push({
          text: `create ${type} record: dns_record_protected: record is ` +
            `managed by ${plan.managedBy}`,
          code: 'dns_record_protected',
        });
        return false;
      }
      const verb = plan.action === 'update' ? 'update' : 'create';
      try {
        const res = plan.action === 'update' ?
          await client.updateRecord(node.domain, plan.current, ip) :
          await client.createRecord(node.domain,
              {name: node.recordName, type, ip});
        if (!isObject(res) || !res.taskId) {
          out.errors.push({
            text: `${verb} ${type} record: DreamHost returned no task ID`,
          });
          return false;
        }
        out.tasks.push({
          taskId: res.taskId, type, name: node.recordName, ip,
          status: res.status || 'scheduled',
        });
        node.debug(`${verb} ${type} record accepted: task ${res.taskId}`);
        return true;
      } catch (err) {
        out.errors.push(describeError(`${verb} ${type} record`, err, key));
        return false;
      }
    }

    /**
     * Handles an update run
     * @param {object} payload - msg.payload as an object
     * @param {object} client - DreamHost client
     * @param {string} key - API key to mask
     * @return {Promise<object>} reply payload
     */
    async function updateRun(payload, client, key) {
      const out = {tasks: [], errors: []};
      let ips;
      try {
        ips = await resolveIps(payload);
      } catch (err) {
        out.errors.push(describeError('public IP lookup', err, key));
        return buildPayload({checks: 0, updatedIPv4: false,
          updatedIPv6: false}, out.tasks, out.errors);
      }
      const base = {
        updatedIPv4: false, updatedIPv6: false, checks: 0,
        publicIPv4: ips.v4 === null ? undefined : ips.v4,
        publicIPv6: ips.v6 === null ? undefined : ips.v6,
      };
      if (ips.v4 === null && ips.v6 === null) {
        out.errors.push({text: 'public IP lookup: could not determine a ' +
          'public IPv4 or IPv6 address; set payload.publicIPv4 or ' +
          'payload.publicIPv6'});
        return buildPayload(base, out.tasks, out.errors);
      }
      let records;
      try {
        records = await client.listRecords(node.domain, node.recordName);
      } catch (err) {
        out.errors.push(describeError('list records', err, key));
        return buildPayload(base, out.tasks, out.errors);
      }
      if (ips.v4 !== null) {
        base.updatedIPv4 =
          await syncFamily(client, records, 'A', ips.v4, out, key);
      }
      if (ips.v6 !== null) {
        base.updatedIPv6 =
          await syncFamily(client, records, 'AAAA', ips.v6, out, key);
      }
      return buildPayload(base, out.tasks, out.errors);
    }

    node.on('input', async function(msg, send, done) {
      let payload;
      let key = '';
      try {
        const account = accountKey(RED, node.account);
        key = account.key;
        if (account.error) {
          payload = buildPayload({checks: 0}, [], [{text: account.error}]);
        } else if (node.domain === '') {
          payload = buildPayload({checks: 0}, [], [{text: NO_DOMAIN}]);
        } else {
          payload = await updateRun(isObject(msg.payload) ? msg.payload : {},
              clientFor(key, msg.payload), key);
        }
      } catch (err) {
        payload = buildPayload({checks: 0}, [], [{
          text: redact('unexpected error: ' + redact(err, key), key),
        }]);
      }
      payload.updateErrorMsg = payload.errorMsg;
      reply(node, msg, payload, payload.pending ? 1 : 0, send, done, key);
    });
  }
  RED.nodes.registerType('Dreamhost DNS Updater', DreamHostNode);
};
