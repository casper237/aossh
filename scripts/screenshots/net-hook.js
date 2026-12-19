// Loaded into the app's main process only while taking README screenshots
// (electron -r). It sends connections to the demo host names to the local demo
// SSH server, so the screenshots show ordinary host names and port 22 while no
// real server is ever contacted. The app itself is not changed.
const net = require('net');

const DEMO_PORT = Number(process.env.AOSSH_DEMO_PORT);
const isDemoHost = (h) => typeof h === 'string' && h.endsWith('.example.com');

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (opts && typeof opts === 'object' && isDemoHost(opts.host)) {
    opts.host = '127.0.0.1';
    opts.port = DEMO_PORT;
  } else if (typeof args[0] === 'number' && isDemoHost(args[1])) {
    args[0] = DEMO_PORT;
    args[1] = '127.0.0.1';
  }
  return connect.apply(this, args);
};
