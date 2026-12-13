// Uso: npm run logs
const resumirLogs = require('./resumen');

const resumen = resumirLogs();
if (!resumen) {
    console.log('No hay archivos de log.');
} else {
    console.log('Resumen de', resumen.archivo);
    console.table(resumen.niveles);
}
