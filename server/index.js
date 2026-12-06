import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import multer from 'multer';
import { Server } from 'socket.io';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { db } from './database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

const clientDist = path.resolve(__dirname, '../client/dist');
app.use(express.static(clientDist));
app.get(/^(?!\/api|\/uploads|\/socket\.io).*/, (req, res, next) => {
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(clientDist, 'index.html'));
});

const rooms = new Map([['Umum', []], ['Tim Desain', []], ['Acak', []]]);
const users = new Map();
const privateMessages = new Map();
const accountIds = new Map();
const loginHistory = [];

const accountPasswords = new Map();
const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => ({
  salt,
  hash: crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex')
});
const verifyPassword = (password, stored) => stored && stored.hash === crypto.pbkdf2Sync(password, stored.salt, 120000, 32, 'sha256').toString('hex');

const privateKey = (firstId, secondId) => [firstId, secondId].sort().join(':');

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, path.join(__dirname, 'uploads')),
  filename: (_req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_')}`)
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'File tidak ditemukan' });
  res.json({ url: `/uploads/${req.file.filename}`, name: req.file.originalname, size: req.file.size });
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

io.on('connection', (socket) => {
  socket.on('join', ({ username, room, password }) => {
    const safeName = String(username || '').trim().slice(0, 30);
    const cleanPassword = String(password || '');
    if (!safeName || cleanPassword.length < 6) {
      socket.emit('join-result', { ok: false, error: 'Nama dan kata sandi minimal 6 karakter diperlukan.' });
      return;
    }

    const accountKey = safeName.toLowerCase();
    const loginIp = socket.handshake.address || 'unknown';
    const block = loginBlockStatus(loginIp, accountKey);
    if (block.blocked) {
      socket.emit('join-result', {
        ok: false,
        error: `Login diblokir sementara. Coba lagi dalam ${block.remaining} menit.`,
        retryAfterMinutes: block.remaining
      });
      return;
    }

    let isAdmin = false;

    if (accountKey === 'admin') {
      isAdmin = verifyPassword(cleanPassword, accountPasswords.get('admin'));
      if (!isAdmin) {
        registerLoginFailure(socket, accountKey);
        socket.emit('join-result', { ok: false, error: 'Kata sandi Admin salah.' });
        return;
      }
      clearLoginFailures.run(loginIp, accountKey);
    } else {
      const existingAccount = findAccount.get(accountKey);
      if (!existingAccount) {
        const credentials = hashPassword(cleanPassword);
        const newUserId = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        insertAccount.run(newUserId, safeName, accountKey, credentials.salt, credentials.hash, 0, new Date().toISOString());
        accountPasswords.set(accountKey, credentials);
      } else if (!verifyPassword(cleanPassword, { salt: existingAccount.password_salt, hash: existingAccount.password_hash })) {
        registerLoginFailure(socket, accountKey);
        socket.emit('join-result', { ok: false, error: 'Nama pengguna atau kata sandi salah.' });
        return;
      }

      if (existingAccount) clearLoginFailures.run(loginIp, accountKey);
    }

    let userId = accountIds.get(safeName);
    if (!userId) {
      userId = `USR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      accountIds.set(safeName, userId);
    }
    socket.username = safeName;
    socket.userId = userId;
    socket.isAdmin = isAdmin;
    socket.room = room && rooms.has(room) ? room : 'Umum';
    socket.join(socket.room);
    const user = {
      id: socket.id,
      userId,
      username: safeName,
      room: socket.room,
      online: true,
      isAdmin,
      ip: socket.handshake.address,
      connectedAt: new Date().toISOString()
    };
    users.set(socket.id, user);
    loginHistory.push({ username: safeName, userId, ip: user.ip, at: user.connectedAt, isAdmin });
    insertLogin.run(userId, user.ip, user.connectedAt);

    socket.emit('join-result', { ok: true, userId, isAdmin });
    socket.emit('room-history', rooms.get(socket.room).slice(-100));
    io.emit('users', [...users.values()].map(({ ip, isAdmin, connectedAt, ...publicUser }) => publicUser));
    io.to(socket.room).emit('system-message', `${safeName} bergabung ke ${socket.room}`);

    if (isAdmin) {
      socket.emit('admin-data', {
        users: [...users.values()],
        loginHistory: loginHistory.slice(-100),
        privateMessages: [...privateMessages.entries()].map(([key, messages]) => ({ key, messages }))
      });
    }
  });

  socket.on('send-message', (payload) => {
    if (!socket.username) return;
    const message = {
      id: crypto.randomUUID(),
      username: socket.username,
      room: socket.room,
      text: String(payload.text || '').trim().slice(0, 2000),
      attachment: payload.attachment || null,
      createdAt: new Date().toISOString(),
      senderId: socket.id,
    };
    if (!message.text && !message.attachment) return;
    rooms.get(socket.room).push(message);
    io.to(socket.room).emit('message', message);
    insertRoomMessage.run(message.id, socket.room, socket.id, socket.username, message.text, message.attachment ? JSON.stringify(message.attachment) : null, message.createdAt);
  });

  socket.on('open-private-chat', ({ to }) => {
    const key = privateKey(socket.id, to);
    socket.emit('private-history', { key, messages: (privateMessages.get(key) || []).slice(-100) });
  });

  socket.on('send-private-message', (payload) => {
    const to = String(payload.to || '').trim();
    if (!to || !users.has(to)) return;
    const message = {
      id: crypto.randomUUID(),
      fromId: socket.id,
      toId: to,
      username: socket.username,
      text: String(payload.text || '').trim().slice(0, 2000),
      attachment: payload.attachment || null,
      createdAt: new Date().toISOString(),
      private: true
    };
    if (!message.text && !message.attachment) return;
    const key = privateKey(socket.id, to);
    const history = privateMessages.get(key) || [];
    history.push(message);
    privateMessages.set(key, history.slice(-100));
    io.to(socket.id).emit('private-message', message);
    io.to(to).emit('private-message', message);
    insertPrivateMessage.run(message.id, key, socket.id, to, socket.username, message.text, message.attachment ? JSON.stringify(message.attachment) : null, message.createdAt);
  });

  socket.on('private-typing', ({ to, isTyping }) => {
    if (to && users.has(to)) {
      io.to(to).emit('private-typing', { fromId: socket.id, username: socket.username, isTyping: Boolean(isTyping) });
    }
  });

  socket.on('typing', (isTyping) => {
    socket.to(socket.room).emit('typing', { username: socket.username, isTyping: Boolean(isTyping) });
  });

  socket.on('call-offer', ({ to, description }) => {
    io.to(to).emit('call-offer', { from: socket.id, fromName: socket.username, description });
  });

  socket.on('call-answer', ({ to, description }) => {
    io.to(to).emit('call-answer', { from: socket.id, description });
  });

  socket.on('ice-candidate', ({ to, candidate }) => {
    io.to(to).emit('ice-candidate', { from: socket.id, candidate });
  });

  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    users.delete(socket.id);
    if (user) io.to(user.room).emit('system-message', `${user.username} keluar dari ${user.room}`);
    io.emit('users', [...users.values()]);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => console.log(`Chat server berjalan di port ${PORT}`));

const findAccount = db.prepare('SELECT * FROM accounts WHERE username_key = ?');
const insertAccount = db.prepare(`INSERT INTO accounts (id, username, username_key, password_salt, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
const insertLogin = db.prepare('INSERT INTO logins (account_id, ip, logged_at) VALUES (?, ?, ?)');

const getAllAccounts = () => db.prepare('SELECT id, username, is_admin, created_at FROM accounts').all();
const getLoginHistory = () => db.prepare(`SELECT a.username, a.id AS account_id, l.ip, l.logged_at FROM logins l JOIN accounts a ON a.id = l.account_id ORDER BY l.id DESC LIMIT 100`).all();

const insertRoomMessage = db.prepare(`INSERT INTO room_messages (id, room, sender_id, username, text, attachment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
const getRoomHistory = db.prepare('SELECT id, room, sender_id AS senderId, username, text, attachment, created_at AS createdAt FROM room_messages WHERE room = ? ORDER BY created_at DESC LIMIT 100');

const insertPrivateMessage = db.prepare(`INSERT INTO private_messages (id, conversation_key, sender_id, recipient_id, sender_name, text, attachment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const getPrivateHistory = db.prepare('SELECT id, sender_id AS fromId, recipient_id AS toId, sender_name AS username, text, attachment, created_at AS createdAt, 1 AS private FROM private_messages WHERE conversation_key = ? ORDER BY created_at DESC LIMIT 100');

const insertLoginFailure = db.prepare('INSERT INTO login_failures (ip, username_key, failed_at) VALUES (?, ?, ?)');
const countRecentFailures = db.prepare(`SELECT COUNT(*) AS count FROM login_failures WHERE ip = ? AND username_key = ? AND failed_at > ?`);
const clearLoginFailures = db.prepare('DELETE FROM login_failures WHERE ip = ? AND username_key = ?');

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

const loginBlockStatus = (ip, accountKey) => {
  const cutoff = new Date(Date.now() - LOGIN_WINDOW_MS).toISOString();
  const result = countRecentFailures.get(ip, accountKey, cutoff);
  if ((result?.count || 0) < LOGIN_MAX_FAILURES) return { blocked: false, remaining: 0 };

  const oldest = db.prepare('SELECT failed_at FROM login_failures WHERE ip = ? AND username_key = ? ORDER BY failed_at ASC LIMIT 1').get(ip, accountKey);
  const blockedUntil = oldest ? new Date(new Date(oldest.failed_at).getTime() + LOGIN_WINDOW_MS).getTime() : Date.now();
  if (Date.now() >= blockedUntil) {
    clearLoginFailures.run(ip, accountKey);
    return { blocked: false, remaining: 0 };
  }
  return { blocked: true, remaining: Math.ceil((blockedUntil - Date.now()) / 60000) };
};

const registerLoginFailure = (socket, accountKey) => {
  const ip = socket.handshake.address || 'unknown';
  insertLoginFailure.run(ip, accountKey, new Date().toISOString());
};

const ensureAdmin = () => {
  let admin = findAccount.get('admin');
  if (!admin) {
    const credentials = hashPassword('Budho1401');
    insertAccount.run(`USR-ADMIN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, 'Admin', 'admin', credentials.salt, credentials.hash, 1, new Date().toISOString());
    admin = findAccount.get('admin');
  }
  accountPasswords.set('admin', { salt: admin.password_salt, hash: admin.password_hash });
  accountIds.set(admin.username, admin.id);
};
ensureAdmin();

for (const account of getAllAccounts()) {
  accountIds.set(account.username, account.id);
}

for (const roomName of rooms.keys()) {
  const saved = getRoomHistory.all(roomName).reverse();
  rooms.set(roomName, saved);
}

const savedPrivate = db.prepare('SELECT * FROM private_messages ORDER BY created_at ASC').all();
for (const row of savedPrivate) {
  const history = privateMessages.get(row.conversation_key) || [];
  history.push({
    id: row.id,
    fromId: row.sender_id,
    toId: row.recipient_id,
    username: row.sender_name,
    text: row.text,
    attachment: row.attachment ? JSON.parse(row.attachment) : null,
    createdAt: row.created_at,
    private: true
  });
  privateMessages.set(row.conversation_key, history);
}
