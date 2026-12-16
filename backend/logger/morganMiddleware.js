// Registra cada petición HTTP a través de Winston (nivel "http").
const morgan = require('morgan');
const logger = require('./index');

// Sin parámetros: así no se guardan búsquedas de direcciones ni otros datos del usuario.
morgan.token('ruta', req => req.originalUrl.split('?')[0]);

// Las peticiones sin autorización (401 y 403) se registran como WARN; el resto como HTTP.
const sinPermiso = res => res.statusCode === 401 || res.statusCode === 403;
const registrar = (nivel, skip) => morgan(':method :ruta :status :res[content-length] - :response-time ms', {
    skip,
    stream: { write: mensaje => logger[nivel](mensaje.trim()) }
});

module.exports = [
    registrar('http', (req, res) => sinPermiso(res)),
    registrar('warn', (req, res) => !sinPermiso(res))
];
