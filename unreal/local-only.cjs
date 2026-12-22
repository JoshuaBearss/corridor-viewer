// Loaded before Epic's web server (node -r) with -ThisComputerOnly: every port then listens on 127.0.0.1 only.
const net = require('net');
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...a) {
  if (a[0] && typeof a[0] === 'object' && 'port' in a[0]) a[0] = { ...a[0], host: '127.0.0.1' };
  else if (typeof a[0] === 'number' || /^\d+$/.test(a[0])) a = [{ port: Number(a[0]), host: '127.0.0.1' }, ...a.filter((x) => typeof x === 'function')];
  return listen.apply(this, a);
};
