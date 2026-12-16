const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Usuario = require('../models/Usuario');
const logger = require('../logger');
const { manejar, secreto, proteger, instalarProteccion } = require('./sesion');
const V = require('../validacion');
const { instalarGoogle } = require('./oauth');

const normalizar = s => typeof s === 'string' ? s.trim().toLowerCase() : '';
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const demo = process.env.DEMO === 'true';
const opciones = { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/' };

// Registro, sesión y recuperación. Lo que afecta a otras partes del sistema llega por funciones.
function instalarCuentas(app, { alRegistrar, cerrarSesiones }) {
    const secret = secreto();

    // Firma el JWT y lo deja en una cookie httpOnly (mismo mecanismo para contraseña y Google).
    function emitirSesion(res, cuenta) {
        const token = jwt.sign({ version: cuenta.version }, secret, {
            subject: cuenta.id, audience: 'despacho', expiresIn: '8h'
        });
        res.cookie('acceso', token, { ...opciones, maxAge: 8 * 3600000 });
        return token;
    }

    app.post('/api/auth/register', manejar(async (req, res) => {
        const correo = V.correo(req.body?.correo);
        const nombre = V.nombre(req.body?.nombre, 'El nombre completo');
        V.contrasena(req.body?.contrasena);
        const cuenta = await Usuario.registrar({ _id: 'C' + crypto.randomUUID(), nombre, rol: 'cliente' }, correo, req.body.contrasena);
        const usuario = await cuenta.publico();
        try {
            await alRegistrar(usuario);
        } catch (err) {
            // Sin su ficha en el servicio principal la cuenta no sirve: se deshace.
            await Usuario.eliminar(cuenta.id, 'cliente').catch(() => {});
            logger.error(`[Auth] No se pudo crear la ficha de ${cuenta.id}: ${err.message}`);
            throw Object.assign(Error('No se pudo completar el registro. Inténtalo de nuevo.'), { status: 503 });
        }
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
        await cerrarSesiones(cuenta.id);
        res.json({ ok: true });
    }));

    instalarGoogle(app, { emitirSesion, registrarCliente: alRegistrar, demo });

    app.post(['/api/logout', '/api/auth/logout'], proteger(false), manejar(async (req, res) => {
        await Usuario.updateOne({ _id: req.usuario.id, version: req.version }, { $inc: { version: 1 } });
        res.clearCookie('acceso', opciones);
        logger.info(`[Auth] Sesión cerrada: ${req.usuario.id}`);
        await cerrarSesiones(req.usuario.id);
        res.json({ ok: true });
    }));
}

// Todo en un solo proceso (npm start).
function instalarAuth(app, io, registrarCliente) {
    instalarCuentas(app, {
        alRegistrar: registrarCliente,
        cerrarSesiones: id => io.in('usuario:' + id).disconnectSockets(true)
    });
    instalarProteccion(app, io);
}

module.exports = { instalarAuth, instalarCuentas, manejar };
