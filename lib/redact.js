/**
 * Converts a value to text and masks every occurrence of a secret with ***
 * @param {*} value - string, Error, or any JSON-serializable value
 * @param {string|undefined} secret - text to mask (no-op when empty)
 * @return {string}
 */
function redact(value, secret) {
  let text;
  if (typeof value === 'string') {
    text = value;
  } else if (value instanceof Error) {
    text = value.message;
  } else if (value === undefined || value === null) {
    text = '';
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = undefined;
    }
    if (typeof text !== 'string') {
      text = String(value);
    }
  }
  return secret ? text.split(secret).join('***') : text;
}

module.exports = {redact};
