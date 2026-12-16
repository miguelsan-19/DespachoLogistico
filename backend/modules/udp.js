// Socket UDP para hablar con el simulador de flota.
const dgram = require('dgram'); // Módulo nativo de Node.js para sockets UDP

const UDP_PORT = Number(process.env.GATEWAY_PORT || 41234);             // Puerto donde este backend escucha telemetría
const SIMULATOR_UDP_PORT = Number(process.env.SIMULATOR_PORT || 41235);    // Puerto donde el simulador escucha comandos
const SIMULATOR_HOST = process.env.SIMULATOR_HOST || 'localhost';

const udpServer = dgram.createSocket('udp4');

module.exports = { udpServer, UDP_PORT, SIMULATOR_UDP_PORT, SIMULATOR_HOST };
