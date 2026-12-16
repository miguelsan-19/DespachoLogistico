// AMO - Login
const usuarioInput = document.getElementById('loginUsuario');
const passwordInput = document.getElementById('loginPassword');
const errorBox = document.getElementById('loginError');
const btnIngresar = document.getElementById('btnIngresar');

document.getElementById('togglePassword').addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    document.querySelector('#togglePassword i').className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
});

document.querySelectorAll('.amo-demo-row').forEach(row => {
    row.addEventListener('click', () => {
        usuarioInput.value = row.dataset.u;
        passwordInput.value = row.dataset.p;
        usuarioInput.focus();
    });
});

const modos = {
    login: ['Bienvenido', 'Ingresa con tu cuenta para continuar.', 'Ingresar'],
    register: ['Crear cuenta', 'Regístrate como cliente con tu correo y una contraseña de al menos 8 caracteres con letras y números.', 'Registrarme'],
    recover: ['Recuperar acceso', 'Ingresa tu usuario o correo para solicitar un código al administrador.', 'Solicitar código'],
    reset: ['Nueva contraseña', 'Pide el código al administrador. Es válido por 15 minutos. Elige al menos 8 caracteres con letras y números.', 'Guardar contraseña']
};
let modo = 'login';
let demo = false;
let google = false;
function mostrar(m) {
    modo = m;
    const [titulo, ayuda, accion] = modos[m];
    document.getElementById('titulo').textContent = titulo;
    document.getElementById('ayuda').textContent = ayuda;
    document.getElementById('grupoNombre').hidden = m !== 'register';
    document.getElementById('nombre').required = m === 'register';
    document.getElementById('bloqueGoogle').hidden = !google || !['login', 'register'].includes(m);
    document.getElementById('grupoClave').hidden = m === 'recover';
    document.getElementById('identificador').textContent = m === 'register' ? 'Correo' : m === 'reset' ? 'Código de recuperación' : 'Usuario o correo';
    document.getElementById('demo').hidden = !demo || m !== 'login';
    usuarioInput.type = m === 'register' ? 'email' : 'text';
    usuarioInput.placeholder = m === 'register' ? 'nombre@correo.com' : m === 'reset' ? 'Código' : 'Ej. admin';
    if (m === 'reset') usuarioInput.value = '';
    passwordInput.value = '';
    passwordInput.required = m !== 'recover';
    passwordInput.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    btnIngresar.textContent = accion;
    errorBox.classList.add('d-none');
    document.querySelectorAll('[data-mode]').forEach(b => {
        b.hidden = (m === 'login') === (b.dataset.mode === 'login');
    });
}
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => mostrar(b.dataset.mode));
fetch('/api/auth/google/disponible').then(r => r.json()).then(d => {
    google = d.disponible;
    document.getElementById('bloqueGoogle').hidden = !google || !['login', 'register'].includes(modo);
}).catch(() => {});
// Mensaje de error devuelto por el inicio de sesión con Google.
const errorGoogle = new URLSearchParams(location.search).get('error');
if (errorGoogle) {
    errorBox.textContent = errorGoogle;
    errorBox.classList.remove('d-none');
    history.replaceState(null, '', '/login.html');
}

// Validación antes de enviar (mismas reglas que el servidor).
function validarAcceso(correo, contrasena, nombre) {
    if (modo === 'register') {
        if (!/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ' .-]{3,80}$/.test(nombre)) return 'El nombre debe tener de 3 a 80 letras.';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) return 'Ingresa un correo válido, por ejemplo nombre@correo.com.';
    }
    if (modo === 'reset' && !/^[a-f0-9]{40}$/.test(correo)) return 'El código de recuperación tiene 40 caracteres (0-9, a-f).';
    if (modo === 'login' && (!correo || !contrasena)) return 'Ingresa tu usuario y tu contraseña.';
    if (modo === 'recover' && correo.length < 3) return 'Ingresa tu usuario o correo.';
    if (['register', 'reset'].includes(modo)) {
        if (contrasena.length < 8) return 'La contraseña debe tener al menos 8 caracteres.';
        if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(contrasena) || !/\d/.test(contrasena)) return 'La contraseña debe combinar letras y números.';
    }
    return '';
}
fetch('/config-demo').then(r => r.json()).then(config => {
    demo = config.demo;
    document.getElementById('demo').hidden = !demo || modo !== 'login';
});
document.getElementById('acceso').onsubmit = async e => {
    e.preventDefault();
    const correo = usuarioInput.value.trim();
    const contrasena = passwordInput.value;
    const nombre = document.getElementById('nombre').value.trim();
    const problema = validarAcceso(correo, contrasena, nombre);
    if (problema) {
        errorBox.textContent = problema;
        errorBox.classList.remove('d-none');
        return;
    }
    btnIngresar.disabled = true;
    try {
        const res = await fetch('/api/auth/' + modo, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(modo === 'reset' ? { token: correo, contrasena } : { correo, contrasena, nombre })
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || 'Revisa los datos.');
        if (modo === 'login') return window.location.replace('/dashboard');
        if (modo === 'recover') return mostrar('reset');
        const registro = modo === 'register';
        if (!registro) usuarioInput.value = '';
        mostrar('login');
        document.getElementById('ayuda').textContent = registro ? 'Cuenta creada. Ingresa con tu contraseña.' : 'Contraseña actualizada. Ya puedes ingresar.';
    } catch (err) {
        errorBox.textContent = err.message;
        errorBox.classList.remove('d-none');
    } finally {
        btnIngresar.disabled = false;
    }
};
