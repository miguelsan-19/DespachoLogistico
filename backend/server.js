// Centro de Despacho Logístico
// Combina: API REST + MongoDB, WebSockets (Socket.io) para el dashboard en vivo y un socket UDP
// crudo para recibir la telemetría del simulador de flota y enviar comandos de ruta dinámica.
//
// Flujo:
// 1. Telemetría: Simulador (UDP -> 41234) -> Gateway UDP -> Socket.io -> Dashboard Web
// 2. Control Dinámico: Dashboard Web -> Socket.io -> Servidor (UDP -> 41235) -> Simulador

const express = require('express');
const path = require('path');
const fs = require('node:fs');
// .env se carga antes que los módulos, que leen variables al importarse.
const config = path.join(__dirname, '.env');
if (fs.existsSync(config)) process.loadEnvFile(config);
// Antes de cargar los modelos: cada servicio crea solo los índices de lo que le pertenece.
require('./models/conexion');
const { instalarAuth } = require('./routes/auth');
const instalarEnvios = require('./routes/envios');
const logger = require('./logger');
const morganMiddleware = require('./logger/morganMiddleware');
const { app, server, io } = require('./modules/servidor');
const { envios, vehiculosInfo } = require('./modules/estado');
const { registrarCliente } = require('./modules/cuentas');
const { sembrarCuentas } = require('./modules/demos');
const { conectar } = require('./models/conexion');
const Notificacion = require('./models/Notificacion');
const { udpServer, UDP_PORT } = require('./modules/udp');
const { liberar, reservar, tieneChofer } = require('./modules/flota');
const { publicar, iniciarRutaDinamica } = require('./modules/despacho');
const { notificar, entregar } = require('./modules/notificaciones');
const { cargarDatos } = require('./modules/datos');
const { instalarProteccion } = require('./routes/sesion');
const { instalarInterno } = require('./modules/interno');
const { instalarErrores } = require('./modules/errores');
const { iniciarSimulador } = require('./modules/simulador');
const instalarSockets = require('./sockets');
const { seguir: seguirLogs } = require('./utils/logs');
require('./modules/telemetria');

// Con microservicios, las cuentas las atiende services/auth.js detrás del gateway.
const authExterno = process.env.AUTH_EXTERNO === 'true';
if (authExterno) app.set('trust proxy', 'loopback, linklocal, uniquelocal');

app.use(morganMiddleware);
app.use(express.json());
if (authExterno) {
    instalarInterno(app, io, { registrarCliente, entregar });
    instalarProteccion(app, io);
} else {
    instalarAuth(app, io, registrarCliente);
}
app.get(['/', '/index.html'], (req, res) => res.redirect('/dashboard'));
app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, '../frontend', 'index.html')));
app.get('/config-demo', (req, res) => res.json({ demo: process.env.DEMO === 'true' }));
app.use(express.static(path.join(__dirname, '../frontend'), { index: false }));

const crearEnvio = instalarEnvios(app, {
    envios, reservar, liberar, publicar, despachar: iniciarRutaDinamica, notificar, tieneChofer,
    capacidad: id => vehiculosInfo[id]?.capacidadKg
});
app.use('/api/logs', require('./routes/logs'));

instalarErrores(app);

instalarSockets(crearEnvio);

const PORT = process.env.PORT || 3000;
async function iniciar() {
    await conectar(process.env.MONGO_URI);
    // Con un solo proceso, las cuentas y los avisos se guardan en esta misma base.
    if (!authExterno) await Promise.all([sembrarCuentas(), Notificacion.createIndexes()]);
    await cargarDatos();
    // El simulador se lanza cuando el gateway UDP ya puede recibir.
    udpServer.bind(UDP_PORT, iniciarSimulador);
    server.listen(PORT, process.env.HOST, () => logger.info('Centro de Despacho Logístico disponible en http://localhost:' + server.address().port));
    // Dashboard de logs: las líneas nuevas de cualquier servicio llegan en vivo al administrador.
    seguirLogs(registros => io.to('rol:admin').emit('log:nuevo', registros));
}

iniciar().catch(err => {
    logger.error(`No se pudo iniciar. Verifica MongoDB y backend/.env. ${err.name} ${err.code || ''}`);
    process.exit(1);
});
