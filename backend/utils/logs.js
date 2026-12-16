// Lectura de los archivos de log para el dashboard del administrador.
// Formato de cada línea (logger/index.js):  2026-12-16T14:00:29.782-0500 [INFO]: (auth) mensaje
// Las líneas que no empiezan con fecha (trazas de error) se agregan al registro anterior.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const logDir = () => process.env.LOG_DIR || path.join(__dirname, '../logs');
const NIVELES = ['ERROR', 'WARN', 'INFO', 'HTTP', 'DEBUG'];
const LINEA = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}) \[([A-Z]+)\]: (?:\(([a-z_-]+)\) )?(.*)$/;
const ARCHIVO = /^application-(\d{4}-\d{2}-\d{2})\.log(\.gz)?$/;

// Días con log disponibles, del más reciente al más antiguo.
function dias(dir = logDir()) {
    if (!fs.existsSync(dir)) return [];
    const vistos = new Map();
    for (const f of fs.readdirSync(dir)) {
        const m = ARCHIVO.exec(f);
        if (m && (!vistos.has(m[1]) || !m[2])) vistos.set(m[1], f); // preferir el .log sin comprimir
    }
    return [...vistos.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([dia, archivo]) => ({ dia, archivo }));
}

function parsear(texto, servicioPorDefecto = 'principal') {
    const registros = [];
    for (const cruda of texto.split('\n')) {
        const linea = cruda.replace(/\r+$/, ''); // tolerar finales \r\n o \r sueltos
        if (!linea.trim()) continue;
        const m = LINEA.exec(linea);
        if (m) {
            registros.push({ ts: Date.parse(m[1].replace(/(\d{2})(\d{2})$/, '$1:$2')), nivel: m[2], servicio: m[3] || servicioPorDefecto, mensaje: m[4] });
        } else if (registros.length) {
            registros.at(-1).mensaje += '\n' + linea; // continuación de una traza
        }
    }
    return registros;
}

function leerDia(dia, dir = logDir()) {
    const item = dias(dir).find(d => d.dia === dia);
    if (!item) return null;
    let datos = fs.readFileSync(path.join(dir, item.archivo));
    if (item.archivo.endsWith('.gz')) datos = zlib.gunzipSync(datos);
    return parsear(datos.toString('utf8'));
}

// Resumen + registros filtrados de un día.
function consultar({ dia, nivel, servicio, q, limite = 300 } = {}, dir = logDir()) {
    const disponibles = dias(dir);
    const elegido = dia && disponibles.some(d => d.dia === dia) ? dia : disponibles[0]?.dia;
    if (!elegido) return { dias: [], dia: null, niveles: {}, servicios: [], porHora: [], total: 0, registros: [] };
    const todos = leerDia(elegido, dir) || [];

    const niveles = Object.fromEntries(NIVELES.map(n => [n, 0]));
    const servicios = new Set();
    const porHora = Array.from({ length: 24 }, (_, hora) => ({ hora, ERROR: 0, WARN: 0, INFO: 0, HTTP: 0 }));
    for (const r of todos) {
        niveles[r.nivel] = (niveles[r.nivel] || 0) + 1;
        servicios.add(r.servicio);
        // Hora local del log (los timestamps llevan su propio desfase, p. ej. -0500).
        const hora = Number(new Date(r.ts - 5 * 3600000).toISOString().slice(11, 13));
        if (porHora[hora] && r.nivel in porHora[hora]) porHora[hora][r.nivel]++;
    }

    const niveleSel = nivel ? String(nivel).toUpperCase().split(',').filter(n => NIVELES.includes(n)) : [];
    const texto = typeof q === 'string' ? q.trim().toLowerCase().slice(0, 100) : '';
    const filtrados = todos.filter(r =>
        (!niveleSel.length || niveleSel.includes(r.nivel)) &&
        (!servicio || r.servicio === servicio) &&
        (!texto || r.mensaje.toLowerCase().includes(texto)));
    const max = Math.min(Math.max(Number(limite) || 300, 1), 1000);

    return {
        dias: disponibles.map(d => d.dia), dia: elegido, niveles, servicios: [...servicios].sort(), porHora,
        total: todos.length, coincidencias: filtrados.length,
        registros: filtrados.slice(-max).reverse() // los más recientes primero
    };
}

// Sigue el archivo del día y llama a alNuevo(registros) con cada línea nueva.
// Lee el archivo (y no los eventos del logger) para incluir los logs de todos los servicios.
function seguir(alNuevo, { intervalo = 2000, dir = logDir() } = {}) {
    let archivo = null, posicion = 0, resto = '';
    const revisar = () => {
        try {
            const actual = dias(dir).find(d => !d.archivo.endsWith('.gz'));
            if (!actual) return;
            const ruta = path.join(dir, actual.archivo);
            const tam = fs.statSync(ruta).size;
            if (ruta !== archivo || tam < posicion) {
                // Primer arranque: empezar al final. Cambio de día o rotación: desde el inicio del nuevo archivo.
                posicion = archivo === null ? tam : 0;
                archivo = ruta; resto = '';
            }
            if (tam <= posicion) return;
            const fd = fs.openSync(ruta, 'r');
            const buf = Buffer.alloc(Math.min(tam - posicion, 512 * 1024));
            fs.readSync(fd, buf, 0, buf.length, posicion);
            fs.closeSync(fd);
            posicion += buf.length;
            const texto = resto + buf.toString('utf8');
            const corte = texto.lastIndexOf('\n');
            resto = corte < 0 ? texto : texto.slice(corte + 1);
            const nuevos = parsear(corte < 0 ? '' : texto.slice(0, corte));
            if (nuevos.length) alNuevo(nuevos);
        } catch { /* el archivo puede estar rotando: se reintenta en el siguiente ciclo */ }
    };
    const t = setInterval(revisar, intervalo);
    t.unref();
    revisar();
    return () => clearInterval(t);
}

module.exports = { dias, parsear, consultar, seguir, NIVELES };
