// Conexión a MongoDB. Los índices y colecciones se crean solo para los modelos que cada servicio declara suyos.
const mongoose = require('mongoose');

mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const conectar = uri => mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });

module.exports = { conectar };
