// Microservicio de autenticación: registro, sesión y recuperación de contraseña.
const path = require('node:path');
const fs = require('node:fs');
const config = path.join(__dirname, '../.env');
if (fs.existsSync(config)) process.loadEnvFile(config);
// Antes de cargar los modelos: cada servicio crea solo los índices de lo que le pertenece.
require('../models/conexion');
const express = require('express');
const logger = require('../logger');
const morganMiddleware = require('../logger/morganMiddleware');
const Usuario = require('../models/Usuario');
const { instalarCuentas } = require('../routes/auth');
const { llamar, exigirClave } = require('../modules/interno');
const { autenticarLocal } = require('../routes/sesion');
const { sembrarCuentas } = require('../modules/demos');
const { conectar } = require('../models/conexion');
const { instalarErrores } = require('../modules/errores');

const PORT = process.env.AUTH_PORT || 3002;
const CORE_URL = process.env.CORE_URL || 'http://127.0.0.1:3001';

// Cerrar sesiones es un aviso: si el principal no responde, la sesión ya quedó invalidada aquí.
async function avisar(ruta, datos) {
    try {
        await llamar(CORE_URL + '/interno/' + ruta, datos);
    } catch (err) {
        logger.error(`No se pudo avisar al servicio principal (${ruta}): ${err.message}`);
    }
}

const app = express();
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(morganMiddleware);
app.use(express.json());
instalarCuentas(app, {
    // La ficha del cliente la crea el servicio principal; si falla, se deshace el registro.
    alRegistrar: usuario => llamar(CORE_URL + '/interno/clientes', usuario),
    cerrarSesiones: id => avisar('cerrar-sesiones', { id })
});

// Rutas internas para el servicio principal (no salen por el gateway).
const interno = express.Router();
interno.use(express.json());
exigirClave(interno);
interno.post('/sesion', async (req, res, next) => {
    try {
        const sesion = typeof req.body?.token === 'string' && await autenticarLocal(req.body.token);
        sesion ? res.json(sesion) : res.status(401).json({ error: 'Sesión no válida.' });
    } catch (err) { next(err); }
});
interno.post('/cuentas', async (req, res, next) => {
    try {
        const { _id, rol, nombre, username, password } = req.body || {};
        if (!['cliente', 'chofer'].includes(rol) || typeof _id !== 'string') return res.status(400).json({ error: 'Datos inválidos.' });
        await Usuario.registrar({ _id, rol, nombre }, username, password);
        res.status(201).json({ ok: true });
    } catch (err) { next(err); }
});
interno.post('/cuentas/eliminar', async (req, res, next) => {
    try {
        const { id, rol } = req.body || {};
        await Usuario.eliminar(String(id), String(rol));
        res.json({ ok: true });
    } catch (err) { next(err); }
});
interno.post('/cuentas/renombrar', async (req, res, next) => {
    try {
        const { id, nombre } = req.body || {};
        await Usuario.updateOne({ _id: String(id) }, { $set: { nombre: String(nombre) } }, { runValidators: true });
        res.json({ ok: true });
    } catch (err) { next(err); }
});
app.use('/interno', interno);
instalarErrores(app);

conectar(process.env.MONGO_URI)
    .then(() => sembrarCuentas())
    .then(() => app.listen(PORT, process.env.HOST || '127.0.0.1', () => logger.info('Servicio de autenticación listo en el puerto ' + PORT)))
    .catch(err => {
        logger.error(`No se pudo iniciar la autenticación. ${err.name} ${err.code || ''}`);
        process.exit(1);
    });
