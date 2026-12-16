// Arranca el simulador de flota junto con el backend (se desactiva con SIMULADOR=false).
const { fork } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const logger = require('../logger');

function iniciarSimulador() {
    if (process.env.SIMULADOR === 'false') return;
    // fork abre un canal con el hijo: si el backend se cierra, el simulador también.
    const hijo = fork(path.join(__dirname, '../../simulator/fleet-simulator.js'), { silent: true });
    for (const salida of [hijo.stdout, hijo.stderr]) {
        readline.createInterface({ input: salida }).on('line', linea => {
            // La telemetría normal llega cada dos segundos: no se muestra.
            if (linea.trim() && !linea.startsWith('[UDP out]')) logger.info(`[Simulador] ${linea}`);
        });
    }
    hijo.on('exit', codigo => logger.warn(`[Simulador] Se detuvo (código ${codigo}). ¿Ya hay otro simulador en marcha?`));
}

module.exports = { iniciarSimulador };
