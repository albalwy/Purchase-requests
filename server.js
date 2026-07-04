const express = require('express');
const session = require('express-session');
const path = require('path');
const { getSetting } = require('./src/db');
const { requireLogin } = require('./src/auth');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/public', express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: getSetting('session_secret'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 12 * 60 * 60 * 1000 }
}));

app.use((req, res, next) => {
  res.locals.companyName = getSetting('company_name');
  res.locals.currentPath = req.path;
  res.locals.user = null;
  next();
});

app.use('/', require('./src/routes/main'));
app.use('/', requireLogin, require('./src/routes/requests'));
app.use('/', requireLogin, require('./src/routes/plans'));
app.use('/', requireLogin, require('./src/routes/orders'));
app.use('/', requireLogin, require('./src/routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'غير موجود', message: 'الصفحة المطلوبة غير موجودة.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'خطأ', message: err.message || 'حدث خطأ غير متوقع.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`نظام إدارة طلبات المشتريات يعمل على http://localhost:${PORT}`));
