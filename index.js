module.exports = function(RED) {
  require('./lib/nodes/account')(RED);
  require('./lib/nodes/updater')(RED);
  require('./lib/nodes/task-status')(RED);
};
