// Inicio de sesión con Google (OAuth 2.0, flujo "authorization code" con PKCE).
//
// 1. GET /api/auth/google            -> redirige a la pantalla de consentimiento de Google.
// 2. Google vuelve a /api/auth/google/callback?code=...&state=...
// 3. El servidor cambia el código por un access token, consulta el perfil (correo verificado)
//    y busca o crea la cuenta. Después emite el mismo JWT que el login con contraseña.
//
// Variables en backend/.env:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
//   GOOGLE_REDIRECT_URI (opcional, por defecto http://localhost:PUERTO/api/auth/google/callback)
//   GOOGLE_DOMINIO_ADMIN (opcional, por defecto espe.edu.ec; vacío para que nadie sea admin)
//
// Rol de las cuentas nuevas: administrador si la cuenta de Google pertenece al dominio
// de GOOGLE_DOMINIO_ADMIN; cliente en cualquier otro caso. Las cuentas que ya existen conservan su rol.
const crypto = require('node:crypto');
const cookie = require('cookie');
const Usuario = require('../models/Usuario');
const logger = require('../logger');

const AUTORIZAR = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const PERFIL = 'https://openidconnect.googleapis.com/v1/userinfo';
const base64url = buf => buf.toString('base64url');

function configuracion() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI ||
        `http://localhost:${process.env.PORT || 3000}/api/auth/google/callback`;
    return { clientId, clientSecret, redirectUri };
}

const dominioAdmin = () => (process.env.GOOGLE_DOMINIO_ADMIN ?? 'espe.edu.ec').trim().toLowerCase();

// Lee el id_token que Google entrega directamente en el intercambio del código (HTTPS, servidor a servidor).
function leerIdToken(idToken, clientId, sub) {
    try {
        const datos = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString());
        const emisor = ['https://accounts.google.com', 'accounts.google.com'].includes(datos.iss);
        if (emisor && datos.aud === clientId && datos.sub === sub && datos.exp * 1000 > Date.now()) return datos;
    } catch { /* token ilegible */ }
    return null;
}

// "hd" lo pone Google solo en cuentas de Workspace del dominio; el correo solo no basta.
function esAdmin(correo, hd) {
    const dominio = dominioAdmin();
    return Boolean(dominio) && typeof hd === 'string' && hd.toLowerCase() === dominio && correo.endsWith('@' + dominio);
}

function instalarGoogle(app, { emitirSesion, registrarCliente, demo }) {
    // Cookie temporal (10 min) con el state y el code_verifier de PKCE.
    // sameSite 'lax' para que el navegador la envíe cuando Google redirige de vuelta.
    const opcionesTemp = {
        httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true',
        path: '/api/auth/google', maxAge: 10 * 60 * 1000
    };
    const volverAlLogin = (res, motivo) => res.redirect('/login.html?error=' + encodeURIComponent(motivo));

    app.get('/api/auth/google/disponible', (req, res) => res.json({ disponible: Boolean(configuracion()) }));

    app.get('/api/auth/google', (req, res) => {
        const cfg = configuracion();
        if (!cfg) return volverAlLogin(res, 'El inicio de sesión con Google no está configurado.');
        const state = base64url(crypto.randomBytes(24));
        const verifier = base64url(crypto.randomBytes(48));
        const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
        res.cookie('oauth_google', JSON.stringify({ state, verifier }), opcionesTemp);
        const params = new URLSearchParams({
            client_id: cfg.clientId,
            redirect_uri: cfg.redirectUri,
            response_type: 'code',
            scope: 'openid email profile',
            state,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            prompt: 'select_account'
        });
        res.redirect(`${AUTORIZAR}?${params}`);
    });

    app.get('/api/auth/google/callback', async (req, res) => {
        const cfg = configuracion();
        if (!cfg) return volverAlLogin(res, 'El inicio de sesión con Google no está configurado.');
        let guardado;
        try {
            guardado = JSON.parse(cookie.parse(req.headers.cookie || '').oauth_google || 'null');
        } catch { guardado = null; }
        res.clearCookie('oauth_google', { ...opcionesTemp, maxAge: undefined });

        const { code, state, error } = req.query;
        if (error) return volverAlLogin(res, 'Cancelaste el inicio de sesión con Google.');
        if (typeof code !== 'string' || typeof state !== 'string' || !guardado ||
            typeof guardado.state !== 'string' || state.length !== guardado.state.length ||
            !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(guardado.state))) {
            logger.warn(`[Auth] OAuth Google con state inválido desde ${req.ip}`);
            return volverAlLogin(res, 'La solicitud de Google no es válida. Inténtalo de nuevo.');
        }

        try {
            // Cambiar el código por un access token (servidor a servidor).
            const respuesta = await fetch(TOKEN, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    code, client_id: cfg.clientId, client_secret: cfg.clientSecret,
                    redirect_uri: cfg.redirectUri, grant_type: 'authorization_code', code_verifier: guardado.verifier
                }),
                signal: AbortSignal.timeout(10000)
            });
            const tokens = await respuesta.json();
            if (!respuesta.ok || !tokens.access_token) throw Error('token ' + respuesta.status);

            const perfilRes = await fetch(PERFIL, {
                headers: { Authorization: 'Bearer ' + tokens.access_token },
                signal: AbortSignal.timeout(10000)
            });
            const perfil = await perfilRes.json();
            if (!perfilRes.ok || !perfil.sub) throw Error('perfil ' + perfilRes.status);
            if (!perfil.email || perfil.email_verified !== true) {
                return volverAlLogin(res, 'Tu cuenta de Google no tiene un correo verificado.');
            }

            const correo = perfil.email.toLowerCase();
            let cuenta = await Usuario.findOne({ googleId: perfil.sub });
            if (!cuenta) {
                // Vincular con una cuenta existente con el mismo correo, o crear un cliente nuevo.
                cuenta = await Usuario.findOne({ username: correo });
                if (cuenta) {
                    if (cuenta.googleId && cuenta.googleId !== perfil.sub) throw Error('correo vinculado a otra cuenta de Google');
                    cuenta.googleId = perfil.sub;
                    await cuenta.save();
                } else {
                    const hd = leerIdToken(tokens.id_token, cfg.clientId, perfil.sub)?.hd;
                    const rol = esAdmin(correo, hd) ? 'admin' : 'cliente';
                    const nombre = String(perfil.name || correo.split('@')[0]).replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ' .-]/g, '').trim().slice(0, 80) || 'Cliente';
                    cuenta = await Usuario.registrar({ _id: (rol === 'admin' ? 'A' : 'C') + crypto.randomUUID(), nombre, rol });
                    cuenta.username = correo;
                    cuenta.googleId = perfil.sub;
                    await cuenta.save();
                    if (rol === 'cliente') {
                        try {
                            await registrarCliente(await cuenta.publico());
                        } catch (err) {
                            await Usuario.eliminar(cuenta.id, rol).catch(() => {});
                            throw err;
                        }
                    }
                    logger.info(`[Auth] Cuenta creada con Google: ${cuenta.id} (${rol})`);
                }
            }
            if (cuenta.demo && !demo) return volverAlLogin(res, 'Esta cuenta no está disponible.');

            emitirSesion(res, cuenta);
            logger.info(`[Auth] Inicio de sesión con Google: ${cuenta.id}`);
            // Redirigir desde una página propia: la cookie de sesión es SameSite=Strict
            // y no viajaría en una redirección que empezó en google.com.
            res.type('html').send('<!DOCTYPE html><meta charset="utf-8"><title>Ingresando…</title>' +
                '<script>location.replace("/dashboard")</script><a href="/dashboard">Continuar</a>');
        } catch (err) {
            logger.error(`[Auth] Falló el inicio de sesión con Google: ${err.message}`);
            volverAlLogin(res, 'No se pudo iniciar sesión con Google. Inténtalo de nuevo.');
        }
    });
}

module.exports = { instalarGoogle };
