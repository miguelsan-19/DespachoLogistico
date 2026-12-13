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
    register: ['Crear cuenta', 'Regístrate como cliente con tu correo y una contraseña de al menos 8 caracteres.', 'Registrarme'],
    recover: ['Recuperar acceso', 'Ingresa tu usuario o correo para solicitar un código al administrador.', 'Solicitar código'],
    reset: ['Nueva contraseña', 'Pide el código al administrador. Es válido por 15 minutos. Elige al menos 8 caracteres.', 'Guardar contraseña']
};
let modo = 'login';
let demo = false;
function mostrar(m) {
    modo = m;
    const [titulo, ayuda, accion] = modos[m];
    document.getElementById('titulo').textContent = titulo;
    document.getElementById('ayuda').textContent = ayuda;
    document.getElementById('grupoNombre').hidden = m !== 'register';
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
fetch('/config-demo').then(r => r.json()).then(config => {
    demo = config.demo;
    document.getElementById('demo').hidden = !demo || modo !== 'login';
});
document.getElementById('acceso').onsubmit = async e => {
    e.preventDefault();
    const correo = usuarioInput.value.trim();
    const contrasena = passwordInput.value;
    const nombre = document.getElementById('nombre').value.trim();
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
