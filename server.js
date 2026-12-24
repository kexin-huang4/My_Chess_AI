import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Server } from 'socket.io';
import { Chess } from 'chess.js';

const PORT = Number(process.env.PORT || 3001);
const RECONNECT_GRACE_MS = 90_000;
const ROOM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const rooms = new Map();
const matchmakingQueue = [];
const socketRooms = new Map();

const httpServer = createServer((request, response) => {
    if (request.url === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, service: 'my-chess-ai-multiplayer' }));
        return;
    }

    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('Multiplayer server is running.');
});

const allowedOrigins = process.env.CLIENT_ORIGINS
    ? process.env.CLIENT_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean)
    : null;

const io = new Server(httpServer, {
    cors: {
        origin(origin, callback) {
            // Local development and same-origin requests are allowed by default.
            if (!origin || !allowedOrigins || allowedOrigins.includes(origin)) {
                callback(null, true);
            } else {
                callback(new Error('This website is not allowed to connect to the game server.'));
            }
        },
        methods: ['GET', 'POST']
    },
    pingInterval: 25_000,
    pingTimeout: 20_000
});

function cleanName(value) {
    const cleaned = String(value || 'Guest')
        .replace(/[<>\u0000-\u001f]/g, '')
        .trim()
        .slice(0, 18);
    return cleaned || 'Guest';
}

function cleanToken(value) {
    const token = String(value || '').trim();
    return /^[A-Za-z0-9_-]{12,100}$/.test(token) ? token : null;
}

function cleanCode(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function createRoomCode() {
    let code;
    do {
        code = Array.from(randomBytes(6), byte => ROOM_ALPHABET[byte % ROOM_ALPHABET.length]).join('');
    } while (rooms.has(code));
    return code;
}

function createRoom(isPrivate) {
    const code = createRoomCode();
    const room = {
        code,
        isPrivate,
        game: new Chess(),
        players: { w: null, b: null },
        clocks: { w: 0, b: 0 },
        activeSince: 0,
        status: 'waiting'
    };
    rooms.set(code, room);
    return room;
}

function makePlayer(socket, name, token) {
    return {
        name: cleanName(name),
        token,
        socketId: socket.id,
        disconnectedAt: 0,
        expiryTimer: null
    };
}

function attachPlayer(room, color, socket, name, token) {
    const existing = room.players[color];
    if (existing?.expiryTimer) clearTimeout(existing.expiryTimer);

    room.players[color] = makePlayer(socket, name, token);
    socketRooms.set(socket.id, { code: room.code, color });
    socket.join(room.code);
}

function emitError(socket, message) {
    socket.emit('online-error', { message });
}

function connected(player) {
    return Boolean(player?.socketId && io.sockets.sockets.has(player.socketId));
}

function pauseClock(room) {
    if (room.status !== 'active' || !room.activeSince) return;
    const color = room.game.turn();
    room.clocks[color] += Math.max(0, Date.now() - room.activeSince);
    room.activeSince = 0;
}

function updateRoomStatus(room) {
    if (room.game.isGameOver()) {
        room.status = 'finished';
        room.activeSince = 0;
        return;
    }

    const hasWhite = Boolean(room.players.w);
    const hasBlack = Boolean(room.players.b);

    if (hasWhite && hasBlack && connected(room.players.w) && connected(room.players.b)) {
        if (room.status !== 'active' || !room.activeSince) {
            room.activeSince = Date.now();
        }
        room.status = 'active';
    } else if (hasWhite && hasBlack) {
        pauseClock(room);
        room.status = 'paused';
    } else {
        pauseClock(room);
        room.status = 'waiting';
    }
}

function serializeRoom(room, viewerColor) {
    const history = room.game.history({ verbose: true });
    return {
        code: room.code,
        private: room.isPrivate,
        viewerColor,
        fen: room.game.fen(),
        moves: history.map(move => ({
            from: move.from,
            to: move.to,
            promotion: move.promotion || null
        })),
        turn: room.game.turn(),
        status: room.status,
        clocks: { w: room.clocks.w, b: room.clocks.b },
        activeSince: room.activeSince,
        serverNow: Date.now(),
        players: {
            w: room.players.w ? {
                name: room.players.w.name,
                connected: connected(room.players.w)
            } : null,
            b: room.players.b ? {
                name: room.players.b.name,
                connected: connected(room.players.b)
            } : null
        }
    };
}

function broadcastState(room) {
    for (const color of ['w', 'b']) {
        const player = room.players[color];
        if (connected(player)) {
            io.to(player.socketId).emit('game-state', serializeRoom(room, color));
        }
    }
}

function removeFromQueue(socketId) {
    for (let index = matchmakingQueue.length - 1; index >= 0; index--) {
        if (matchmakingQueue[index].socketId === socketId) {
            matchmakingQueue.splice(index, 1);
        }
    }
}

function findColorByToken(room, token) {
    if (room.players.w?.token === token) return 'w';
    if (room.players.b?.token === token) return 'b';
    return null;
}

function cleanupRoom(room) {
    for (const color of ['w', 'b']) {
        const player = room.players[color];
        if (player?.expiryTimer) clearTimeout(player.expiryTimer);
        if (player?.socketId) {
            socketRooms.delete(player.socketId);
            io.sockets.sockets.get(player.socketId)?.leave(room.code);
        }
    }
    rooms.delete(room.code);
}

function expireDisconnectedPlayer(roomCode, color, token) {
    const room = rooms.get(roomCode);
    if (!room) return;

    const player = room.players[color];
    if (!player || player.token !== token || player.socketId) return;

    room.players[color] = null;

    // Random matches are not reusable by room code after the reconnect window.
    if (!room.isPrivate) {
        const remaining = room.players[color === 'w' ? 'b' : 'w'];
        if (connected(remaining)) {
            io.to(remaining.socketId).emit('opponent-left', {
                message: 'Your opponent did not reconnect. You can search for a new match.'
            });
        }
        cleanupRoom(room);
        return;
    }

    updateRoomStatus(room);
    if (!room.players.w && !room.players.b) {
        cleanupRoom(room);
    } else {
        broadcastState(room);
    }
}

function disconnectPlayer(socket) {
    const assignment = socketRooms.get(socket.id);
    if (!assignment) return;

    socketRooms.delete(socket.id);
    const room = rooms.get(assignment.code);
    if (!room) return;

    const player = room.players[assignment.color];
    if (!player || player.socketId !== socket.id) return;

    player.socketId = null;
    player.disconnectedAt = Date.now();
    updateRoomStatus(room);
    broadcastState(room);

    const token = player.token;
    player.expiryTimer = setTimeout(() => {
        expireDisconnectedPlayer(room.code, assignment.color, token);
    }, RECONNECT_GRACE_MS);
}

io.on('connection', socket => {
    socket.on('find-match', data => {
        if (socketRooms.has(socket.id)) {
            emitError(socket, 'You are already in an online room. Leave it before searching again.');
            return;
        }

        const token = cleanToken(data?.token);
        if (!token) {
            emitError(socket, 'Could not create your guest session. Please try again.');
            return;
        }

        removeFromQueue(socket.id);
        let waitingPlayer = null;
        while (matchmakingQueue.length && !waitingPlayer) {
            const candidate = matchmakingQueue.shift();
            if (candidate.socket.connected && candidate.socketId !== socket.id && candidate.token !== token) {
                waitingPlayer = candidate;
            }
        }

        if (!waitingPlayer) {
            matchmakingQueue.push({
                socket,
                socketId: socket.id,
                token,
                name: cleanName(data?.name)
            });
            socket.emit('queue-status', { message: 'Searching for an opponent. You can cancel at any time.' });
            return;
        }

        const room = createRoom(false);
        attachPlayer(room, 'w', waitingPlayer.socket, waitingPlayer.name, waitingPlayer.token);
        attachPlayer(room, 'b', socket, data?.name, token);
        room.status = 'active';
        room.activeSince = Date.now();

        // Tell both players immediately when matchmaking finds a partner.
        waitingPlayer.socket.emit('match-found', {
            yourName: waitingPlayer.name,
            opponentName: cleanName(data?.name),
            color: 'w'
        });
        socket.emit('match-found', {
            yourName: cleanName(data?.name),
            opponentName: waitingPlayer.name,
            color: 'b'
        });
        broadcastState(room);
    });

    socket.on('cancel-matchmaking', () => {
        removeFromQueue(socket.id);
    });

    socket.on('create-room', data => {
        if (socketRooms.has(socket.id)) {
            emitError(socket, 'Leave your current online room before creating another one.');
            return;
        }

        const token = cleanToken(data?.token);
        if (!token) {
            emitError(socket, 'Could not create your guest session. Please try again.');
            return;
        }

        removeFromQueue(socket.id);
        const room = createRoom(true);
        attachPlayer(room, 'w', socket, data?.name, token);
        room.status = 'waiting';
        socket.emit('room-created', { code: room.code });
        broadcastState(room);
    });

    socket.on('join-room', data => {
        if (socketRooms.has(socket.id)) {
            emitError(socket, 'Leave your current online room before joining another one.');
            return;
        }

        const code = cleanCode(data?.code);
        const token = cleanToken(data?.token);
        const room = rooms.get(code);

        if (!token) {
            emitError(socket, 'Could not create your guest session. Please try again.');
            return;
        }
        if (!room || !room.isPrivate) {
            emitError(socket, 'That private room was not found. Check the code and try again.');
            return;
        }

        const alreadyJoined = findColorByToken(room, token);
        if (alreadyJoined) {
            emitError(socket, 'This guest session is already in that room. Try refreshing the page.');
            return;
        }

        const color = !room.players.w ? 'w' : !room.players.b ? 'b' : null;
        if (!color) {
            emitError(socket, 'That room already has two players.');
            return;
        }

        removeFromQueue(socket.id);
        attachPlayer(room, color, socket, data?.name, token);
        updateRoomStatus(room);
        broadcastState(room);
    });

    socket.on('resume-room', data => {
        const code = cleanCode(data?.code);
        const token = cleanToken(data?.token);
        const room = rooms.get(code);

        if (!room || !token) {
            emitError(socket, 'Your previous room is no longer available.');
            return;
        }

        const color = findColorByToken(room, token);
        if (!color) {
            emitError(socket, 'Your guest session was not found in that room.');
            return;
        }

        const player = room.players[color];
        if (player.socketId && player.socketId !== socket.id) {
            const previousSocket = io.sockets.sockets.get(player.socketId);
            if (previousSocket?.connected) previousSocket.disconnect(true);
        }

        attachPlayer(room, color, socket, data?.name || player.name, token);
        updateRoomStatus(room);
        broadcastState(room);
    });

    socket.on('make-move', data => {
        const assignment = socketRooms.get(socket.id);
        const room = assignment ? rooms.get(assignment.code) : null;
        if (!room) {
            emitError(socket, 'You are not currently in an online game.');
            return;
        }
        if (room.status !== 'active') {
            emitError(socket, 'The game is paused or waiting for another player.');
            return;
        }
        if (room.game.turn() !== assignment.color) {
            emitError(socket, 'It is not your turn.');
            return;
        }

        const from = String(data?.from || '').toLowerCase();
        const to = String(data?.to || '').toLowerCase();
        const promotion = String(data?.promotion || 'q').toLowerCase();
        if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)
            || !['q', 'r', 'b', 'n'].includes(promotion)) {
            emitError(socket, 'That move could not be read. Please try again.');
            return;
        }

        let move;
        try {
            move = room.game.move({ from, to, promotion });
        } catch {
            move = null;
        }
        if (!move) {
            emitError(socket, 'That move is not legal. Choose a highlighted destination.');
            return;
        }

        const movingColor = assignment.color;
        room.clocks[movingColor] += room.activeSince
            ? Math.max(0, Date.now() - room.activeSince)
            : 0;
        room.activeSince = room.game.isGameOver() ? 0 : Date.now();
        updateRoomStatus(room);
        broadcastState(room);
    });

    socket.on('leave-room', () => {
        const assignment = socketRooms.get(socket.id);
        if (!assignment) return;

        const room = rooms.get(assignment.code);
        if (!room) {
            socketRooms.delete(socket.id);
            return;
        }

        for (const color of ['w', 'b']) {
            const player = room.players[color];
            if (player?.socketId && player.socketId !== socket.id) {
                io.to(player.socketId).emit('opponent-left', {
                    message: 'Your opponent left the game.'
                });
            }
        }
        cleanupRoom(room);
    });

    socket.on('disconnect', () => {
        removeFromQueue(socket.id);
        disconnectPlayer(socket);
    });
});

httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`My Chess AI multiplayer server is running on port ${PORT}.`);
    console.log(`Health check: http://localhost:${PORT}/health`);
});
