var createError = require('http-errors');
require('dotenv').config();
var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
var compression = require('compression');
var helmet = require('helmet');
var cors = require('cors');
var rateLimit = require('express-rate-limit');
var swaggerUi = require('swagger-ui-express');
var YAML = require('yamljs');
var winstonLogger = require('./utils/logger');
var errorHandler = require('./middleware/errorHandler');

// Alamat asli pengunjung hilang di proxy depan (semua terlihat dari satu IP),
// jadi batas per IP dibuat longgar dan simpan jawaban dihitung per sesi tes.
const createLimiter = (options = {}) => rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 1500 : 5000,
  message: { error: 'Too many requests, please try again later.' },
  handler: (req, res, next, o) => {
    winstonLogger.warn(`Rate limit exceeded for key: ${req.ip} ${req.path}`);
    res.status(o.statusCode).send(o.message);
  },
  ...options
});


var indexRouter = require('./routes/index');
var usersRouter = require('./routes/users');

var app = express();
app.set('trust proxy', 1); // di belakang nginx; tanpa ini rate limit menghitung semua pengunjung sebagai satu IP

app.use(helmet({ crossOriginResourcePolicy: false })); // Allow cross-origin API requests
app.use(cors()); // Allow CORS *
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
// Slider autosaves have their own per-IP budget so exhausting it cannot
// also block loading the session, opening the report or starting a test.
const limiter = createLimiter();
const evaluationLimiter = createLimiter({
  max: 400,
  keyGenerator: (req) => (req.path.match(/^\/v0\.3\/submissions\/([^/]+)\/evaluate/i) || [])[1] || req.ip,
  validate: { keyGeneratorIpFallback: false, ip: false },
});
app.use('/api/', (req, res, next) => {
  const saving = req.method === 'POST' && /^\/v0\.3\/submissions\/[^/]+\/evaluate\/?$/i.test(req.path);
  return (saving ? evaluationLimiter : limiter)(req, res, next);
});
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', indexRouter);
app.use('/users', usersRouter);

// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// Centralized Error Handling
app.use(errorHandler);

module.exports = app;
