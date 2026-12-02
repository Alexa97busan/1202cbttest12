const express = require('express');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT_DIR = __dirname;

const BLOCKED_PATHS = [
  '/node_modules',
  '/scripts',
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/start_web.sh',
  '/stop_web.sh',
];

app.use((req, res, next) => {
  const reqPath = req.path.toLowerCase();
  if (BLOCKED_PATHS.some((p) => reqPath === p || reqPath.startsWith(p + '/'))) {
    return res.status(404).end();
  }
  next();
});

app.use(express.static(ROOT_DIR, { dotfiles: 'ignore' }));

app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});
