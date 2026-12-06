const {isIP} = require('node:net');

const TASK_PENDING = 'scheduled';
const TASK_SUCCESS = 'success';

/**
 * Normalizes a subdomain into a DNS record name
 * @param {string|undefined} subdomain - configured subdomain
 * @return {string} trimmed subdomain, or '@' for the zone apex
 */
function recordName(subdomain) {
  const name = String(subdomain === undefined || subdomain === null ?
    '' : subdomain).trim();
  return name === '' ? '@' : name;
}

/**
 * Returns the canonical text form of an IP address
 * @param {string} ip - IPv4 or IPv6 address
 * @return {string|null} canonical address, or null if not an IP
 */
function canonicalIp(ip) {
  if (!isIP(ip)) {
    return null;
  }
  if (isIP(ip) === 4) {
    return ip;
  }
  try {
    return new URL('http://[' + ip + ']').hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/**
 * Decides what to do so that the record of a type points at an IP
 * @param {object[]} records - existing records for the name
 * @param {string} type - 'A' or 'AAAA'
 * @param {string} ip - desired IP address
 * @param {string} name - record name the records must have
 * @return {object} {action: 'none'|'update'|'create'|'protected', ...}
 */
function planChange(records, type, ip, name) {
  const want = String(name).toLowerCase();
  const same = records.filter((r) => r.type === type &&
    String(r.name).toLowerCase() === want);
  const free = same.filter((r) => r.isProtected !== true);
  const wanted = canonicalIp(ip);
  if (wanted !== null && free.some((r) => canonicalIp(r.value) === wanted)) {
    return {action: 'none'};
  }
  if (free.length > 0) {
    return {action: 'update', current: free[0]};
  }
  const locked = same.find((r) => r.isProtected === true);
  if (locked) {
    return {action: 'protected', managedBy: locked.managedBy};
  }
  return {action: 'create'};
}

/**
 * @param {*} status - task status
 * @return {boolean} true while the task is still scheduled
 */
function isTaskPending(status) {
  return status === TASK_PENDING;
}

/**
 * @param {*} status - task status
 * @return {boolean} true unless the task is scheduled or succeeded
 */
function isTaskFailed(status) {
  return status !== TASK_PENDING && status !== TASK_SUCCESS;
}

module.exports = {
  recordName,
  canonicalIp,
  planChange,
  TASK_PENDING,
  isTaskPending,
  isTaskFailed,
};
