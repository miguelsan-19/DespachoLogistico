// Logger de la aplicación: consola, archivo diario y archivo aparte de errores.
// Los logs usan la hora de Ecuador (UTC-5, sin horario de verano), también en contenedores que corren en UTC.
process.env.TZ ||= 'America/Guayaquil';
const path = require('path');
const { createLogger, format, transports } = require('winston');
require('winston-daily-rotate-file');

const logDir = process.env.LOG_DIR || path.join(__dirname, '../logs');
const servicio = process.env.SERVICIO ? `(${process.env.SERVICIO}) ` : '';

const logger = createLogger({
    level: 'debug', // incluye el nivel http de las peticiones
    format: format.combine(
        format.timestamp({ format: 'YYYY-MM-DDTHH:mm:ss.SSSZZ' }), // sin espacios: utils/resumen.js lo necesita
        format.printf(({ timestamp, level, message }) => `${timestamp} [${level.toUpperCase()}]: ${servicio}${message}`)
    ),
    transports: [
        new transports.Console(),
        new transports.DailyRotateFile({
            filename: 'application-%DATE%.log',
            datePattern: 'YYYY-MM-DD',
            dirname: logDir,
            zippedArchive: true,
            maxSize: '20m',
            maxFiles: '10d',
        }),
        new transports.File({ filename: path.join(logDir, 'error.log'), level: 'error' })
    ]
});

module.exports = logger;
