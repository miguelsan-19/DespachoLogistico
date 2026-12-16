// Comunicación HTTP entre los servicios.
const { createHmac } = require('node:crypto');
const { secreto } = require('../routes/sesion');

// Clave derivada de JWT_SECRET: así no hace falta otra variable en .env.
const claveInterna = () => createHmac('sha256', secreto()).update('interno').digest('hex');

async function llamar(url, datos) {
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-interno': claveInterna() },
        body: JSON.stringify(datos),
        signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) throw Object.assign(Error('respondió ' + res.status), { status: res.status });
    return res.json();
}

// Cierra /interno a quien no tenga la clave. El gateway tampoco lo expone.
function exigirClave(app) {
    app.use('/interno', (req, res, next) => {
        if (req.headers['x-interno'] !== claveInterna()) return res.status(403).json({ error: 'No permitido.' });
        next();
    });
}

// Rutas del servicio principal que llaman los demás.
function instalarInterno(app, io, { registrarCliente, entregar }) {
    exigirClave(app);
    app.post('/interno/clientes', (req, res, next) => {
        registrarCliente(req.body).then(() => res.json({ ok: true }), next);
    });
    app.post('/interno/cerrar-sesiones', (req, res) => {
        io.in('usuario:' + req.body.id).disconnectSockets(true);
        res.json({ ok: true });
    });
    app.post('/interno/emitir', (req, res) => {
        entregar(req.body);
        res.json({ ok: true });
    });
}

module.exports = { claveInterna, llamar, exigirClave, instalarInterno };
