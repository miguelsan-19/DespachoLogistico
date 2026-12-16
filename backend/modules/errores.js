// Respuesta 404 y manejo de errores, comunes a los servicios HTTP.
const logger = require('../logger');

function instalarErrores(app) {
    // Ninguna ruta anterior respondió.
    app.use((req, res) => {
        logger.warn(`Ruta no encontrada: ${req.method} ${req.originalUrl.split('?')[0]}`);
        res.status(404).json({ error: 'Ruta no encontrada.' });
    });
    app.use((err, req, res, next) => {
        let status = err.status || 500;
        let error = err.status ? err.message : 'No se pudo completar la operación.';
        if (err.code === 11000) [status, error] = [409, 'Usuario ya registrado.'];
        else if (err.name === 'ValidationError' || err.type === 'entity.parse.failed') [status, error] = [400, 'Datos inválidos.'];
        // En errores del cliente no se anota err.message: puede traer correos o contraseñas.
        const origen = `${req.method} ${req.originalUrl.split('?')[0]} ${status}`;
        if (status < 500) logger.warn(`${origen} - ${error}`);
        else logger.error(`${origen} - ${err.stack || err.message}`);
        res.status(status).json({ error });
    });
}

module.exports = { instalarErrores };
