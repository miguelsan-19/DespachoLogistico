// Comprobación de la sesión (JWT). La usan el servicio principal y el de autenticación.
const cookie = require('cookie');
const jwt = require('jsonwebtoken');
const Usuario = require('../models/Usuario');
const logger = require('../logger');

const manejar = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const demo = process.env.DEMO === 'true';

function secreto() {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 32) throw Error('Configura JWT_SECRET con al menos 32 caracteres.');
    return secret;
}

// Con AUTH_URL (microservicios) la sesión se consulta al servicio de autenticación, dueño de las cuentas.
async function autenticar(req, token) {
    const auth = req.headers.authorization;
    token ||= auth ? /^Bearer (\S+)$/i.exec(auth)?.[1] : cookie.parse(req.headers.cookie || '').acceso;
    if (!process.env.AUTH_URL) return autenticarLocal(token);
    if (typeof token !== 'string') return null;
    try {
        return await require('../modules/interno').llamar(process.env.AUTH_URL + '/interno/sesion', { token });
    } catch (err) {
        if (err.status === 401) return null;
        throw err;
    }
}

async function autenticarLocal(token) {
    let claims;
    try {
        claims = jwt.verify(token, secreto(), { algorithms: ['HS256'], audience: 'despacho' });
    } catch {
        return null;
    }
    const cuenta = await Usuario.findById(claims.sub);
    if (!cuenta || cuenta.version !== claims.version || (cuenta.demo && !demo)) return null;
    return { usuario: await cuenta.publico(), exp: claims.exp, version: cuenta.version };
}

const proteger = pagina => manejar(async (req, res, next) => {
    const sesion = await autenticar(req);
    if (!sesion) {
        if (pagina) return res.redirect('/login.html');
        logger.warn(`[Auth] 401 Acceso no autorizado: ${req.method} ${req.originalUrl.split('?')[0]} desde ${req.ip}`);
        return res.status(401).json({ error: 'Acceso no autorizado. Inicia sesión.' });
    }
    req.usuario = sesion.usuario;
    req.version = sesion.version;
    next();
});

// Protege la API, las páginas del panel y las conexiones de Socket.io.
function instalarProteccion(app, io) {
    secreto();
    app.use('/api', proteger(false));
    app.get(['/', '/dashboard', '/index.html'], proteger(true));
    app.get('/api/me', (req, res) => res.json({ usuario: req.usuario }));
    io.use(async (socket, next) => {
        try {
            const sesion = await autenticar(socket.request, socket.handshake.auth?.token);
            if (!sesion) {
                logger.warn(`[Auth] Acceso no autorizado por Socket.io desde ${socket.handshake.address}`);
                return next(Error('Inicia sesión.'));
            }
            socket.data.usuario = sesion.usuario;
            const timer = setTimeout(() => socket.disconnect(true), sesion.exp * 1000 - Date.now());
            socket.once('disconnect', () => clearTimeout(timer));
            next();
        } catch { next(Error('No se pudo comprobar la sesión.')); }
    });
}

module.exports = { manejar, secreto, proteger, instalarProteccion, autenticarLocal };
