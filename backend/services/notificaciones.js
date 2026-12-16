// Microservicio de notificaciones: guarda los avisos y pide al principal que los envíe.
const path = require('node:path');
const fs = require('node:fs');
const config = path.join(__dirname, '../.env');
if (fs.existsSync(config)) process.loadEnvFile(config);
// Antes de cargar los modelos: cada servicio crea solo los índices de lo que le pertenece.
require('../models/conexion');
const express = require('express');
const logger = require('../logger');
const morganMiddleware = require('../logger/morganMiddleware');
const Notificacion = require('../models/Notificacion');
const { conectar } = require('../models/conexion');
const { guardarAviso, marcarEnBase, listarAvisos } = require('../modules/avisos');
const { llamar, exigirClave } = require('../modules/interno');
const { instalarErrores } = require('../modules/errores');

const PORT = process.env.NOTIF_PORT || 3003;
const CORE_URL = process.env.CORE_URL || 'http://127.0.0.1:3001';

const app = express();
app.use(morganMiddleware);
app.use(express.json());
exigirClave(app);
app.post('/interno/notificar', async (req, res, next) => {
    try {
        const aviso = await guardarAviso(req.body);
        logger.info(`[Avisos] ${aviso.id} para ${aviso.para}`);
        // Si el envío en vivo falla, el aviso ya quedó guardado.
        await llamar(CORE_URL + '/interno/emitir', aviso)
            .catch(err => logger.error(`[Avisos] No se pudo enviar ${aviso.id}: ${err.message}`));
        res.json(aviso);
    } catch (err) { next(err); }
});
app.post('/interno/leidas', async (req, res, next) => {
    try {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(id => typeof id === 'string') : [];
        await marcarEnBase(ids);
        res.json({ ok: true });
    } catch (err) { next(err); }
});
app.post('/interno/historial', async (req, res, next) => {
    try { res.json(await listarAvisos()); } catch (err) { next(err); }
});
instalarErrores(app);

conectar(process.env.MONGO_URI)
    .then(() => Notificacion.createIndexes())
    .then(() => app.listen(PORT, process.env.HOST || '127.0.0.1', () => logger.info('Servicio de notificaciones listo en el puerto ' + PORT)))
    .catch(err => {
        logger.error(`No se pudieron iniciar las notificaciones. ${err.name} ${err.code || ''}`);
        process.exit(1);
    });
