const express = require('express');
const resumirLogs = require('../utils/resumen');

const router = express.Router();

// GET /api/logs/resumen (solo administrador)
router.get('/resumen', (req, res) => {
    if (req.usuario?.rol !== 'admin') return res.status(403).json({ error: 'Solo administradores.' });
    const resumen = resumirLogs();
    if (!resumen) return res.status(404).json({ error: 'No hay archivos de log.' });
    res.json(resumen);
});

module.exports = router;
