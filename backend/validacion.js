// Reglas de validación compartidas por la API REST y los eventos Socket.io.
// Cada función lanza un error con status 400 y un mensaje claro para el usuario.

function invalido(mensaje) {
    throw Object.assign(Error(mensaje), { status: 400 });
}

const TEXTO_NOMBRE = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ' .-]+$/;
const TEXTO_LIBRE = /^[^<>{}]*$/; // sin etiquetas HTML ni llaves
const PLACA = /^[A-Z]{3}-\d{3,4}$/;
const TELEFONO = /^0\d{8,9}$/; // fijo (9 dígitos) o celular (10 dígitos) de Ecuador
const USUARIO = /^[a-z0-9._@-]{3,60}$/;
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const TIPOS_VEHICULO = ['Moto', 'Camioneta', 'Furgoneta', 'Camión'];
const LICENCIAS = ['A', 'A1', 'B', 'C', 'C1', 'D', 'D1', 'E', 'E1', 'F', 'G'];
const ESTADOS_RUTA = ['planificada', 'en_curso', 'completada', 'cancelada'];
const ESTADOS_INCIDENCIA = ['abierta', 'en_revision', 'resuelta'];
const PRIORIDADES = ['baja', 'media', 'alta', 'critica'];
const TIPOS_NOVEDAD = ['accidente', 'falla_mecanica', 'trafico', 'retraso', 'paquete', 'cliente_ausente', 'otro'];

// Texto con longitud mínima/máxima. Si opcional y viene vacío devuelve ''.
function texto(valor, campo, { min = 1, max = 200, opcional = false, patron = TEXTO_LIBRE, mensajePatron } = {}) {
    if (valor === undefined || valor === null || (typeof valor === 'string' && !valor.trim())) {
        if (opcional) return '';
        invalido(`${campo} es obligatorio.`);
    }
    if (typeof valor !== 'string') invalido(`${campo} no es válido.`);
    const limpio = valor.trim().replace(/\s+/g, ' ');
    if (limpio.length < min) invalido(`${campo} debe tener al menos ${min} caracteres.`);
    if (limpio.length > max) invalido(`${campo} admite como máximo ${max} caracteres.`);
    if (patron && !patron.test(limpio)) invalido(mensajePatron || `${campo} contiene caracteres no permitidos.`);
    return limpio;
}

function nombre(valor, campo = 'El nombre') {
    return texto(valor, campo, { min: 3, max: 80, patron: TEXTO_NOMBRE, mensajePatron: `${campo} solo puede tener letras y espacios.` });
}

function numero(valor, campo, { min, max, opcional = false, entero = false } = {}) {
    if (valor === undefined || valor === null || valor === '') {
        if (opcional) return null;
        invalido(`${campo} es obligatorio.`);
    }
    const n = Number(valor);
    if (!Number.isFinite(n)) invalido(`${campo} debe ser un número.`);
    if (entero && !Number.isInteger(n)) invalido(`${campo} debe ser un número entero.`);
    if (min !== undefined && n < min) invalido(`${campo} debe ser como mínimo ${min}.`);
    if (max !== undefined && n > max) invalido(`${campo} debe ser como máximo ${max}.`);
    return n;
}

function opcion(valor, campo, lista, { opcional = false } = {}) {
    if ((valor === undefined || valor === null || valor === '') && opcional) return null;
    if (!lista.includes(valor)) invalido(`${campo} no es válido. Opciones: ${lista.join(', ')}.`);
    return valor;
}

function placa(valor) {
    const p = texto(valor, 'La placa', { min: 7, max: 8, patron: null }).toUpperCase();
    if (!PLACA.test(p)) invalido('La placa debe tener el formato ABC-1234 (3 letras, guion y 3 o 4 dígitos).');
    return p;
}

function telefono(valor) {
    const t = texto(valor, 'El teléfono', { opcional: true, min: 9, max: 10, patron: null }).replace(/[\s-]/g, '');
    if (t && !TELEFONO.test(t)) invalido('El teléfono debe empezar con 0 y tener 9 dígitos (fijo) o 10 (celular).');
    return t;
}

// Cédula ecuatoriana: 10 dígitos, provincia 01-24 (o 30) y dígito verificador (módulo 10).
function cedula(valor, { opcional = true } = {}) {
    const c = texto(valor, 'La cédula', { opcional, min: 10, max: 10, patron: null });
    if (!c) return c;
    if (!/^\d{10}$/.test(c)) invalido('La cédula debe tener 10 dígitos.');
    const provincia = Number(c.slice(0, 2));
    if (!((provincia >= 1 && provincia <= 24) || provincia === 30) || Number(c[2]) > 5) {
        invalido('La cédula no corresponde a una cédula ecuatoriana válida.');
    }
    let suma = 0;
    for (let i = 0; i < 9; i++) {
        let d = Number(c[i]) * (i % 2 === 0 ? 2 : 1);
        if (d > 9) d -= 9;
        suma += d;
    }
    if ((10 - (suma % 10)) % 10 !== Number(c[9])) invalido('La cédula no es válida (dígito verificador incorrecto).');
    return c;
}

function coordenadas(valor, campo) {
    const { lat, lng } = valor || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        invalido(`${campo}: coordenadas inválidas.`);
    }
    return { lat, lng };
}

function usuarioAcceso(valor) {
    const u = texto(valor, 'El usuario', { min: 3, max: 60, patron: null }).toLowerCase();
    if (!USUARIO.test(u)) invalido('El usuario solo admite letras minúsculas, números y . _ @ - (3 a 60 caracteres).');
    return u;
}

function correo(valor) {
    const c = texto(valor, 'El correo', { min: 6, max: 120, patron: null }).toLowerCase();
    if (!CORREO.test(c)) invalido('Ingresa un correo válido, por ejemplo nombre@correo.com.');
    return c;
}

// Contraseña: 8 a 72 bytes (límite de bcrypt), con al menos una letra y un número.
function contrasena(valor) {
    if (typeof valor !== 'string' || valor.length < 8) invalido('La contraseña debe tener al menos 8 caracteres.');
    if (Buffer.byteLength(valor) > 72) invalido('La contraseña es demasiado larga (máximo 72 bytes).');
    if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(valor) || !/\d/.test(valor)) invalido('La contraseña debe combinar letras y números.');
    return valor;
}

module.exports = {
    invalido, texto, nombre, numero, opcion, placa, telefono, cedula, coordenadas,
    usuarioAcceso, correo, contrasena,
    TIPOS_VEHICULO, LICENCIAS, ESTADOS_RUTA, ESTADOS_INCIDENCIA, PRIORIDADES, TIPOS_NOVEDAD
};
