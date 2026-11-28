'use strict';
const app = require('../src/app');
app.locals.initialize();
app.listen(Number(process.env.PORT || 7860), '0.0.0.0');
