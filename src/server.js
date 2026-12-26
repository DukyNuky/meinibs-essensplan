'use strict';

require('dotenv').config();

const path = require('node:path');
const express = require('express');
const routes = require('./routes');
const scheduler = require('./scheduler');

const app = express();
app.use(express.json());
app.use('/api', routes);
app.use(express.static(path.join(__dirname, '..', 'public')));

// Express 4 fängt Fehler aus async-Routen nicht selbst; hier landen kaputtes JSON & Co.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ ok: false, message: err.status ? 'Ungültige Anfrage.' : err.message });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`meinibis-essensplan läuft auf http://localhost:${PORT}`);
});

scheduler.start();
