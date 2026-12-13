// Logger de la aplicación: consola, archivo diario y archivo aparte de errores.
const path = require('path');
const { createLogger, format, transports } = require('winston');
require('winston-daily-rotate-file');

const logDir = path.join(__dirname, '../logs');

const logger = createLogger({
    level: 'debug', // incluye el nivel http de las peticiones
    format: format.combine(
        format.timestamp(),
        format.printf(({ timestamp, level, message }) => `${timestamp} [${level.toUpperCase()}]: ${message}`)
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
