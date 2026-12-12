import './loadEnv.js';
import './src/utils/fileLogger.js';
import { Server } from "socket.io";
import { broadcastDevicesStatus, sendInitData, setupEvents, initPasswordSystem } from "./src/socketHandler.js";
import express from 'express';
import http from 'http';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { identify, isProxyMode, isOriginAllowed, clientAuthInfo } from './src/auth/identity.js';
import { uploadsMeta } from './src/state/uploadsMeta.js';
import { createApiV1Router } from './src/api/v1/router.js';

// ✅ Получаем текущую директорию
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ✅ Используем переменные из .env
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const PORT = process.env.WS_PORT || 3000;
const STATUS_CHECK_INTERVAL = Math.max(5, parseInt(process.env.STATUS_CHECK_INTERVAL) || 10);

console.log(`🚀 Fast status check interval: ${STATUS_CHECK_INTERVAL} seconds`);
console.log(`⚡ Status check timeout: ${process.env.STATUS_CHECK_TIMEOUT} seconds`);
console.log(`📁 Upload directory: ${UPLOAD_DIR}`);

// ✅ Создаем директорию для загрузок если её нет
if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    console.log(`📁 Created upload directory: ${UPLOAD_DIR}`);
}

// 🔒 S9: безопасное разрешение пути строго внутри UPLOAD_DIR.
// Возвращает абсолютный путь или null, если путь пытается выйти наружу.
function resolveUploadPath(filename) {
    const safeName = path
        .basename(filename)
        .replace(/[/\\?%*:|"<>\x00-\x1f]/g, '_');
    const safePath = path.normalize(path.join(UPLOAD_DIR, safeName));
    const rel = path.relative(UPLOAD_DIR, safePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return null;
    }
    return safePath;
}

// ✅ Настройка multer для загрузки файлов
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        // 🔒 S8: originalname приходит от клиента и может содержать "../"
        // или абсолютный путь — срезаем путь и вырезаем опасные символы
        const safeName = path
            .basename(file.originalname)
            .replace(/[/\\?%*:|"<>\x00-\x1f]/g, '_');

        const filePath = path.join(UPLOAD_DIR, safeName);

        if (fs.existsSync(filePath)) {
            const nameWithoutExt = path.parse(safeName).name;
            const ext = path.parse(safeName).ext;
            const timestamp = Date.now();
            cb(null, `${nameWithoutExt}_${timestamp}${ext}`);
        } else {
            cb(null, safeName);
        }
    }
});

// ✅ Измените fileFilter для поддержки .bin и .txt
const upload = multer({
    storage,
    limits: {
        fileSize: 100 * 1024 * 1024, // 100MB per file
        files: 50
    },
    fileFilter: (req, file, cb) => {
        // ✅ Разрешаем .bin и .txt файлы
        const allowedTypes = ['.bin', '.txt'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowedTypes.includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error(`Invalid file type "${ext}". Allowed: ${allowedTypes.join(', ')}`));
        }
    }
});

// ✅ Создаем Express приложение
const app = express();

// 🤖 REST API для тестовых приложений (docs/api/README.md). Подключён ДО
// общего JSON-парсера, CORS и проверки пользователя портала ниже: вход только
// по токену, на всё под /api/v1 роутер отвечает сам (в т.ч. 404).
app.use('/api/v1', createApiV1Router());

// ✅ Middleware для парсинга JSON
app.use(express.json());

app.disable('x-powered-by');

// ✅ CORS для HTTP запросов. В AUTH_MODE=proxy CORS не нужен (фронт и API на
// одном адресе за NPM) и вреден: разрешение «*» не нужно никому, кроме атакующего.
if (!isProxyMode()) {
    app.use((req, res, next) => {
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
        if (req.method === 'OPTIONS') {
            return res.sendStatus(200);
        }
        next();
    });
}

// 🔐 Кто прислал запрос (auth/identity.js). В AUTH_MODE=proxy без
// подтверждённого NPM/Authentik пользователя — 401, с чужим Origin — 403.
app.use('/api', (req, res, next) => {
    if (!isOriginAllowed(req.headers.origin)) {
        console.warn(`🔐 HTTP ${req.method} ${req.originalUrl}: foreign Origin ${req.headers.origin}`);
        return res.status(403).json({ success: false, error: 'Forbidden origin' });
    }
    const who = identify(req.headers, req.socket?.remoteAddress);
    if (!who.ok) {
        console.warn(`🔐 HTTP ${req.method} ${req.originalUrl} rejected: ${who.reason}`);
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    req.who = who;
    next();
});

// Текущий пользователь. Фронт дёргает его, чтобы понять, жива ли сессия
// (при истёкшей NPM ответит редиректом на страницу входа).
app.get('/api/auth/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(clientAuthInfo(req.who));
});

// ========== FILE MANAGER API ENDPOINTS ==========

// ✅ Загрузка файлов
app.post('/api/upload', (req, res) => {
    console.log('📤 Upload request received');

    upload.array('files', 50)(req, res, (err) => {
        // Обработка ошибок multer
        if (err) {
            console.error('❌ Upload error:', err);
            console.error('❌ Error code:', err.code);
            console.error('❌ Error message:', err.message);

            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(413).json({
                    success: false,
                    error: `File too large. Maximum size is 100MB per file.`,
                    code: 'FILE_TOO_LARGE'
                });
            }

            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({
                    success: false,
                    error: 'Too many files. Maximum 50 files per request.',
                    code: 'TOO_MANY_FILES'
                });
            }

            return res.status(400).json({
                success: false,
                error: err.message,
                code: err.code || 'UNKNOWN_ERROR'
            });
        }

        // Проверяем, есть ли файлы
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No files uploaded'
            });
        }

        // Проверяем каждый файл на размер (дополнительная защита)
        const oversizedFiles = req.files.filter(f => f.size > 100 * 1024 * 1024);
        if (oversizedFiles.length > 0) {
            return res.status(413).json({
                success: false,
                error: `File(s) too large: ${oversizedFiles.map(f => f.originalname).join(', ')} (max 100MB)`,
                code: 'FILE_TOO_LARGE'
            });
        }

        const uploadedFiles = req.files.map(file => ({
            name: file.originalname,
            size: file.size,
            path: file.path,
            savedName: file.filename
        }));

        // Кто загрузил — для файлового менеджера (uploadedBy в /api/files)
        const uploadedBy = req.who.userId;
        const uploadedAt = Date.now();
        for (const f of uploadedFiles) uploadsMeta.set(f.savedName, { uploadedBy, uploadedAt });

        console.log(`✅ Uploaded ${uploadedFiles.length} file(s) by ${uploadedBy}:`, uploadedFiles.map(f => f.name).join(', '));

        // Если загружен один файл
        if (uploadedFiles.length === 1) {
            return res.json({
                success: true,
                file: uploadedFiles[0]
            });
        }

        // Если несколько файлов
        res.json({
            success: true,
            files: uploadedFiles,
            count: uploadedFiles.length
        });
    });
});

// ✅ Получение списка файлов
app.get('/api/files', (req, res) => {
    fs.readdir(UPLOAD_DIR, (err, files) => {
        if (err) {
            console.error('Failed to read upload directory:', err);
            return res.status(500).json({ error: 'Failed to read directory' });
        }

        const fileList = files.map(file => {
            const filePath = path.join(UPLOAD_DIR, file);
            try {
                const stats = fs.statSync(filePath);
                const meta = uploadsMeta.get(file);
                return {
                    name: file,
                    size: stats.size,
                    modified: stats.mtime,
                    type: path.extname(file).substring(1),
                    // null — файл загружен до учёта загрузивших или положен в каталог вручную
                    uploadedBy: meta?.uploadedBy || null
                };
            } catch (statError) {
                console.error(`Failed to stat file ${file}:`, statError);
                return null;
            }
        }).filter(file => file !== null);

        fileList.sort((a, b) => new Date(b.modified) - new Date(a.modified));

        // Файл убрали из каталога мимо портала — его запись больше не нужна
        for (const name of [...uploadsMeta.keys()]) {
            if (!files.includes(name)) uploadsMeta.delete(name);
        }

        res.json({ files: fileList });
    });
});

// ✅ Скачивание файла
app.get('/api/files/:filename', (req, res) => {
    // 🔒 S9: единая безопасная резолюция пути
    const safePath = resolveUploadPath(req.params.filename);
    if (!safePath) {
        return res.status(403).json({ error: 'Access denied' });
    }

    if (fs.existsSync(safePath)) {
        res.download(safePath, path.basename(safePath));
    } else {
        res.status(404).json({ error: 'File not found' });
    }
});

// ✅ Удаление файла
app.delete('/api/files/:filename', (req, res) => {
    // 🔒 S9: единая безопасная резолюция пути
    const safePath = resolveUploadPath(req.params.filename);
    if (!safePath) {
        return res.status(403).json({ error: 'Access denied' });
    }

    fs.unlink(safePath, (err) => {
        if (err) {
            console.error(`Failed to delete file:`, err);
            return res.status(500).json({ error: 'Failed to delete file' });
        }
        uploadsMeta.delete(path.basename(safePath));
        console.log(`✅ File deleted: ${path.basename(safePath)} by ${req.who.userId}`);
        res.json({ success: true });
    });
});

// ========== СОЗДАЕМ HTTP СЕРВЕР ==========

const server = http.createServer(app);

const io = new Server(server, {
    path: "/socket.io/",
    // proxy: фронт и сокет на одном адресе — CORS выключен
    cors: isProxyMode() ? undefined : {
        origin: "*",
        methods: ["GET", "POST"]
    },
    // 🔐 Защита от cross-site WebSocket hijacking: cookie сессии браузер
    // приложит и к сокету с чужого сайта — проверяем Origin
    allowRequest: (req, callback) => {
        const ok = isOriginAllowed(req.headers.origin);
        if (!ok) console.warn(`🔐 socket.io: foreign Origin ${req.headers.origin}`);
        callback(null, ok);
    },
    pingTimeout: 60000,
    pingInterval: 25000,
    // 🔒 S10: 5MB вместо 100MB. Файлы грузятся через /api/upload (multer),
    // а не сокетами. 100MB на сообщение — вектор OOM.
    maxHttpBufferSize: 5 * 1024 * 1024
});

initPasswordSystem(io);

// 🔐 Пользователь сокета — до регистрации обработчиков (socketHandler.js)
io.use((socket, next) => {
    const who = identify(socket.handshake.headers, socket.handshake.address);
    if (!who.ok) {
        console.warn(`🔐 socket.io rejected: ${who.reason}`);
        return next(new Error('unauthorized'));
    }
    socket.data.who = who;
    next();
});

io.on("connection", (socket) => {
    console.log(`🔌 New client connected. Total: ${io.engine.clientsCount}`);

    setupEvents(socket, io);
    sendInitData(socket);

    socket.on('disconnect', () => {
        console.log(`🔌 Client disconnected. Total: ${io.engine.clientsCount}`);
    });
});

const interval = setInterval(() => {
    try {
        broadcastDevicesStatus(io);
    } catch (error) {
        console.error('Error in status check interval:', error);
    }
}, STATUS_CHECK_INTERVAL * 1000);

// Один непойманный promise-rejection в Node 15+ по умолчанию роняет процесс.
// Логируем и продолжаем (в socket-хендлерах есть fire-and-forget async-вызовы).
process.on('unhandledRejection', (reason) => {
    console.error('💥 Unhandled rejection:', reason);
});

const cleanup = () => {
    console.log('🛑 Received shutdown signal, cleaning up...');
    clearInterval(interval);
    io.close();
    server.close(() => {
        console.log('✅ Server closed successfully');
        process.exit(0);
    });
    // Страховка: если соединения не закрылись за 5 сек — выходим принудительно
    setTimeout(() => {
        console.warn('⚠️ Forced exit after 5s timeout');
        process.exit(1);
    }, 5000).unref();
};

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

server.listen(PORT, () => {
    console.log(`✅ HTTP & WebSocket server started on port ${PORT}`);
    console.log(`📁 Upload directory: ${UPLOAD_DIR}`);
    console.log(`📡 WebSocket path: /socket.io/`);
    console.log(`📁 File API: http://localhost:${PORT}/api/files`);
    console.log(`⚡ Device status checking every ${STATUS_CHECK_INTERVAL} seconds`);
    console.log(`🚀 Server ready!`);
});