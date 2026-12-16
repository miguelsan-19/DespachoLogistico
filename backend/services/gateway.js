// API Gateway: la única puerta de entrada. Reparte cada petición al servicio que corresponde.
const http = require('node:http');
const logger = require('../logger');

const PORT = process.env.PORT || 3000;
// Con Docker los servicios se encuentran por nombre (CORE_HOST, AUTH_HOST).
const CORE = { host: process.env.CORE_HOST || '127.0.0.1', port: Number(process.env.CORE_PORT || 3001) };
const AUTH = { host: process.env.AUTH_HOST || '127.0.0.1', port: Number(process.env.AUTH_PORT || 3002) };

function destino(req) {
    const servicio = /^\/api\/(auth\/|login\/?(\?|$)|logout\/?(\?|$))/.test(req.url) ? AUTH : CORE;
    const headers = { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress };
    delete headers['x-interno'];
    return { host: servicio.host, port: servicio.port, method: req.method, path: req.url, headers };
}

const server = http.createServer((req, res) => {
    if (/^\/interno(\/|\?|$)/i.test(req.url)) return res.writeHead(404).end();
    const proxy = http.request(destino(req), respuesta => {
        res.writeHead(respuesta.statusCode, respuesta.headers);
        respuesta.pipe(res);
    });
    proxy.on('error', err => {
        logger.error(`Servicio no disponible para ${req.method} ${req.url.split('?')[0]}: ${err.code}`);
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Servicio no disponible.' }));
    });
    req.pipe(proxy);
});

// Conexiones WebSocket de Socket.io.
server.on('upgrade', (req, socket, head) => {
    const proxy = http.request(destino(req));
    proxy.on('upgrade', (respuesta, remoto, resto) => {
        const lineas = ['HTTP/1.1 101 Switching Protocols'];
        for (let i = 0; i < respuesta.rawHeaders.length; i += 2) {
            lineas.push(respuesta.rawHeaders[i] + ': ' + respuesta.rawHeaders[i + 1]);
        }
        socket.write(lineas.join('\r\n') + '\r\n\r\n');
        socket.write(resto);
        remoto.write(head);
        remoto.pipe(socket).pipe(remoto);
        remoto.on('error', () => socket.destroy());
        socket.on('error', () => remoto.destroy());
        socket.on('close', () => remoto.destroy());
    });
    proxy.on('response', () => socket.destroy());
    proxy.on('error', () => socket.destroy());
    proxy.end();
});

server.listen(PORT, () => logger.info('Gateway disponible en http://localhost:' + PORT));
