module.exports = function(RED) {
  /**
   * Config node that holds the DreamHost API key
   * @param {object} config - Node Red Config
   */
  function DreamHostAccountNode(config) {
    RED.nodes.createNode(this, config);
  }
  RED.nodes.registerType('dreamhost-account', DreamHostAccountNode, {
    credentials: {
      apiKey: {type: 'password'},
    },
  });
};
