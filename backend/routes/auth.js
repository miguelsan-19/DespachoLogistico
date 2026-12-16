const crypto = require('node:crypto');
const cookie = require('cookie');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Usuario = require('../models/Usuario');
const logger = require('../logger');
const V = require('../validacion');
const { instalarGoogle } = require('./oauth');

const manejar = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const normalizar = s => typeof s === 'string' ? s.trim().toLowerCase() : '';
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const demo = process.env.DEMO === 'true';
const opciones = { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/' };

function instalarAuth(app, io, registrarCliente) {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret.length < 32) throw Error('Configura JWT_SECRET con al menos 32 caracteres.');

    // Firma el JWT y lo deja en una cookie httpOnly (mismo mecanismo para contraseña y Google).
    function emitirSesion(res, cuenta) {
        const token = jwt.sign({ version: cuenta.version }, secret, {
            subject: cuenta.id, audience: 'despacho', expiresIn: '8h'
        });
        res.cookie('acceso', token, { ...opciones, maxAge: 8 * 3600000 });
        return token;
    }

    async function autenticar(req, token) {
        const auth = req.headers.authorization;
        token ||= auth ? /^Bearer (\S+)$/i.exec(auth)?.[1] : cookie.parse(req.headers.cookie || '').acceso;
        let claims;
        try {
            claims = jwt.verify(token, secret, { algorithms: ['HS256'], audience: 'despacho' });
        } catch {
            return null;
        }
        const cuenta = await Usuario.findById(claims.sub);
        if (!cuenta || cuenta.version !== claims.version || (cuenta.demo && !demo)) return null;
        return { usuario: await cuenta.publico(), exp: claims.exp, version: cuenta.version };
    }

    app.post('/api/auth/register', manejar(async (req, res) => {
        const correo = V.correo(req.body?.correo);
        const nombre = V.nombre(req.body?.nombre, 'El nombre completo');
        V.contrasena(req.body?.contrasena);
        const cuenta = await Usuario.registrar({ _id: 'C' + crypto.randomUUID(), nombre, rol: 'cliente' }, correo, req.body.contrasena);
        const usuario = await cuenta.publico();
        registrarCliente(usuario);
        logger.info(`[Auth] Cuenta registrada: ${cuenta.id}`);
        res.status(201).json({ usuario });
    }));

    app.post(['/api/auth/login', '/api/login'], manejar(async (req, res) => {
        const username = normalizar(req.body?.correo ?? req.body?.username);
        const password = req.body?.contrasena ?? req.body?.password;
        if (!username || username.length > 120 || typeof password !== 'string' || !password) {
            return res.status(400).json({ error: 'Ingresa tu usuario y tu contraseña.' });
        }
        const cuenta = await Usuario.findOne({ username }).select('+contrasena');
        if (!cuenta?.contrasena || (cuenta.demo && !demo) || typeof password !== 'string' ||
            !await bcrypt.compare(password, cuenta.contrasena)) {
            // En los logs de sesión solo va el id de la cuenta: ni correos, contraseñas ni tokens.
            logger.warn(`[Auth] Inicio de sesión fallido (${cuenta ? 'cuenta ' + cuenta.id : 'cuenta inexistente'}) desde ${req.ip}`);
            return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
        }
        const token = emitirSesion(res, cuenta);
        logger.info(`[Auth] Inicio de sesión: ${cuenta.id}`);
        res.json({ usuario: await cuenta.publico(), token });
    }));

    app.post('/api/auth/recover', manejar(async (req, res) => {
        const username = normalizar(req.body?.correo);
        const code = crypto.randomBytes(20).toString('hex');
        const cuenta = await Usuario.findOneAndUpdate({ username }, {
            recovery: hash(code), vence: new Date(Date.now() + 900000)
        });
        if (cuenta) console.log('[Recuperación local]', cuenta.username, code);
        // El código solo se muestra en consola; no debe quedar en los archivos de log.
        if (cuenta) logger.info(`[Auth] Recuperación solicitada: ${cuenta.id}`);
        else logger.warn(`[Auth] Recuperación solicitada para una cuenta inexistente desde ${req.ip}`);
        res.json({ message: 'Si existe la cuenta, el administrador recibirá un código válido por 15 minutos.' });
    }));

    app.post('/api/auth/reset', manejar(async (req, res) => {
        const { token, contrasena } = req.body || {};
        if (typeof token !== 'string' || !/^[a-f0-9]{40}$/.test(token.trim())) {
            return res.status(400).json({ error: 'El código de recuperación no es válido.' });
        }
        V.contrasena(contrasena);
        const cuenta = await Usuario.findOneAndUpdate({ recovery: hash(token.trim()), vence: { $gt: new Date() } }, {
            contrasena: await bcrypt.hash(contrasena, 10), $unset: { recovery: 1, vence: 1 }, $inc: { version: 1 }
        });
        if (!cuenta) {
            logger.warn(`[Auth] Restablecimiento con código inválido o caducado desde ${req.ip}`);
            return res.status(400).json({ error: 'Código inválido o caducado.' });
        }
        logger.info(`[Auth] Contraseña restablecida: ${cuenta.id}`);
        io.in('usuario:' + cuenta.id).disconnectSockets(true);
        res.json({ ok: true });
    }));

    instalarGoogle(app, { emitirSesion, registrarCliente, demo });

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
    app.use('/api', proteger(false));
    app.get(['/', '/dashboard', '/index.html'], proteger(true));
    app.get('/api/me', (req, res) => res.json({ usuario: req.usuario }));
    app.post(['/api/logout', '/api/auth/logout'], manejar(async (req, res) => {
        await Usuario.updateOne({ _id: req.usuario.id, version: req.version }, { $inc: { version: 1 } });
        res.clearCookie('acceso', opciones);
        logger.info(`[Auth] Sesión cerrada: ${req.usuario.id}`);
        io.in('usuario:' + req.usuario.id).disconnectSockets(true);
        res.json({ ok: true });
    }));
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

module.exports = { instalarAuth, manejar };
