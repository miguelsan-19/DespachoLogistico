// Arranca los servicios como procesos separados (npm run start:micro).
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const config = path.join(__dirname, '../.env');
if (fs.existsSync(config)) process.loadEnvFile(config);

const web = process.env.PORT || '3000';
const core = process.env.CORE_PORT || '3001';
const auth = process.env.AUTH_PORT || '3002';
const avisos = process.env.NOTIF_PORT || '3003';

// Cada servicio tiene su base de datos. Sin variables propias, se deriva de MONGO_URI (nombre_auth, nombre_avisos).
function base(variable, sufijo) {
    if (process.env[variable]) return process.env[variable];
    const url = new URL(process.env.MONGO_URI);
    url.pathname += sufijo;
    return url.toString();
}
const bdAuth = base('AUTH_MONGO_URI', '_auth');
const bdAvisos = base('AVISOS_MONGO_URI', '_avisos');

const servicios = [
    ['principal', '../server.js', { PORT: core, HOST: '127.0.0.1', AUTH_EXTERNO: 'true', AUTH_URL: 'http://127.0.0.1:' + auth, NOTIF_URL: 'http://127.0.0.1:' + avisos }],
    ['notificaciones', 'notificaciones.js', { NOTIF_PORT: avisos, MONGO_URI: bdAvisos, CORE_URL: 'http://127.0.0.1:' + core }],
    ['auth', 'auth.js', { AUTH_PORT: auth, MONGO_URI: bdAuth, CORE_URL: 'http://127.0.0.1:' + core }],
    ['gateway', 'gateway.js', { PORT: web, CORE_PORT: core, AUTH_PORT: auth }]
];

const procesos = servicios.map(([nombre, archivo, variables]) => spawn(process.execPath, [path.join(__dirname, archivo)], {
    env: { ...process.env, ...variables, SERVICIO: nombre },
    stdio: 'inherit'
}));

// Si un servicio se cae, se detienen los demás para no dejar el sistema a medias.
function detener(codigo) {
    for (const p of procesos) p.kill();
    process.exit(codigo);
}
for (const p of procesos) p.on('exit', codigo => detener(codigo ?? 1));
process.on('SIGINT', () => detener(0));
process.on('SIGTERM', () => detener(0));
