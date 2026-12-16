// Cuenta las entradas por nivel del log diario más reciente.
const fs = require('node:fs');
const path = require('node:path');

const logDir = process.env.LOG_DIR || path.join(__dirname, '../logs');

// Devuelve { archivo, niveles } o null si todavía no hay logs.
function resumirLogs(dir = logDir) {
    if (!fs.existsSync(dir)) return null;
    const archivo = fs.readdirSync(dir)
        .filter(f => /^application-.*\.log(\.\d+)?$/.test(f))
        .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t)[0]?.f;
    if (!archivo) return null;

    const niveles = {};
    for (const linea of fs.readFileSync(path.join(dir, archivo), 'utf8').split('\n')) {
        // Solo el nivel que sigue a la fecha; las trazas de error no cuentan.
        const nivel = /^\S+ \[([A-Z]+)\]:/.exec(linea)?.[1];
        if (nivel) niveles[nivel] = (niveles[nivel] || 0) + 1;
    }
    return { archivo, niveles };
}

module.exports = resumirLogs;
