const express = require('express');
const resumirLogs = require('../utils/resumen');
const { consultar } = require('../utils/logs');

const router = express.Router();

// Solo el administrador puede ver los logs.
router.use((req, res, next) => {
    if (req.usuario?.rol !== 'admin') return res.status(403).json({ error: 'Solo administradores.' });
    next();
});

// GET /api/logs?dia=AAAA-MM-DD&nivel=ERROR,WARN&servicio=auth&q=texto&limite=300
// Devuelve el resumen del día (niveles, actividad por hora, servicios) y los registros filtrados.
router.get('/', (req, res) => {
    const { dia, nivel, servicio, q, limite } = req.query;
    if (dia !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(dia)) return res.status(400).json({ error: 'Fecha inválida (AAAA-MM-DD).' });
    if (servicio !== undefined && !/^[a-z_-]{1,30}$/.test(servicio)) return res.status(400).json({ error: 'Servicio inválido.' });
    res.json(consultar({ dia, nivel, servicio, q, limite }));
});

// GET /api/logs/resumen: cantidad de entradas por nivel del log más reciente
router.get('/resumen', (req, res) => {
    const resumen = resumirLogs();
    if (!resumen) return res.status(404).json({ error: 'No hay archivos de log.' });
    res.json(resumen);
});

module.exports = router;
