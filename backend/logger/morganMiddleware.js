// Registra cada petición HTTP a través de Winston (nivel "http").
const morgan = require('morgan');
const logger = require('./index');

// Sin parámetros: así no se guardan búsquedas de direcciones ni otros datos del usuario.
morgan.token('ruta', req => req.originalUrl.split('?')[0]);

module.exports = morgan(':method :ruta :status :res[content-length] - :response-time ms', {
    stream: { write: mensaje => logger.http(mensaje.trim()) }
});
