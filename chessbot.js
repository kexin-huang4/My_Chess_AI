import { Chess } from 'chess.js';
import { io } from 'socket.io-client';

const chess = new Chess();

const welcomeScreen = document.getElementById('welcome-screen');
const gameScreen = document.getElementById('game-screen');
const modeNameElement = document.getElementById('mode-name');
const welcomeNameInput = document.getElementById('welcome-name');
const backToMenuButton = document.getElementById('back-to-menu');
const onlinePanelTitle = document.getElementById('online-panel-title');
const randomMatchControls = document.getElementById('random-match-controls');
const privateRoomControls = document.getElementById('private-room-controls');
const resultModal = document.getElementById('game-result-modal');
const resultTitle = document.getElementById('result-title');
const resultDetail = document.getElementById('result-detail');
const resultCloseButton = document.getElementById('result-close');
const resultAgainButton = document.getElementById('result-again');
const whiteBoardLabel = document.getElementById('white-board-label');
const blackBoardLabel = document.getElementById('black-board-label');
const boardElement = document.getElementById('board');
const hintElement = document.getElementById('board-hint');
const statusElement = document.getElementById('status');
const statusDetailElement = document.getElementById('status-detail');
const humanStateElement = document.getElementById('human-state');
const computerStateElement = document.getElementById('computer-state');
const historyElement = document.getElementById('history');
const moveCountElement = document.getElementById('move-count');
const newGameButton = document.getElementById('new-game');
const undoButton = document.getElementById('undo');
const difficultySelect = document.getElementById('difficulty');
const engineNoteElement = document.getElementById('engine-note');
const whiteClockElement = document.getElementById('white-clock');
const blackClockElement = document.getElementById('black-clock');

// Online lobby controls and labels.
const onlineNameInput = document.getElementById('online-name');
const findMatchButton = document.getElementById('find-match');
const createRoomButton = document.getElementById('create-private-room');
const joinRoomButton = document.getElementById('join-private-room');
const roomCodeInput = document.getElementById('room-code-input');
const roomDetailsElement = document.getElementById('online-room-details');
const roomCodeDisplay = document.getElementById('room-code-display');
const copyRoomCodeButton = document.getElementById('copy-room-code');
const onlineStatusElement = document.getElementById('online-status');
const matchFoundNotice = document.getElementById('match-found-notice');
const leaveOnlineButton = document.getElementById('leave-online');
const blackPlayerLabel = document.getElementById('black-player-label');
const whitePlayerLabel = document.getElementById('white-player-label');
const opponentNameElement = document.getElementById('opponent-name');
const youNameElement = document.getElementById('you-name');
const opponentLabelElement = document.getElementById('opponent-label');
const youLabelElement = document.getElementById('you-label');
const opponentPieceElement = document.getElementById('opponent-piece');
const youPieceElement = document.getElementById('you-piece');

const SOCKET_SERVER_URL = import.meta.env.VITE_SOCKET_SERVER_URL
    || (import.meta.env.DEV ? 'http://localhost:3001' : window.location.origin);
const socket = io(SOCKET_SERVER_URL, {
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: 8,
    timeout: 10000
});
const ONLINE_SESSION_KEY = 'my-chess-ai-online-session';

const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

const pieceSymbols = {
    w: { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' },
    b: { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' }
};

let selectedSquare = null;
let legalTargets = [];
let lastMove = null;
let computerThinking = false;
let computerTimer = null;
let engineRequestId = 0;

let gameMode = 'computer'; // computer | local | online
let gameStarted = false;
let resultShown = false;
let onlineTurn = 'w';
let onlineClockOffset = 0;

let whiteTime = 0;
let blackTime = 0;
let turnStartedAt = Date.now();
let clockInterval = null;

let audioContext = null;

// Online state. The server is authoritative for legal moves and clocks.
let onlineMode = false;
let onlineSearching = false;
let movePending = false;
let playerColor = 'w';
let onlineRoomStatus = 'offline';
let onlineClockSnapshot = { clocks: { w: 0, b: 0 }, activeSince: 0 };
let onlinePlayers = { w: null, b: null };
let onlineNotice = '';
let lastServerMoveCount = null;
let boardFlipped = false;
let onlineToken = null;
let currentGuestName = 'Guest';

function readOnlineSession() {
    try {
        return JSON.parse(sessionStorage.getItem(ONLINE_SESSION_KEY) || 'null');
    } catch {
        return null;
    }
}

function saveOnlineSession(code = '') {
    if (!onlineToken) return;
    sessionStorage.setItem(ONLINE_SESSION_KEY, JSON.stringify({
        token: onlineToken,
        name: currentGuestName,
        code
    }));
}

function clearOnlineSession() {
    sessionStorage.removeItem(ONLINE_SESSION_KEY);
    onlineToken = null;
}

function getGuestName() {
    const value = onlineNameInput.value.trim().replace(/[<>]/g, '').slice(0, 18);
    return value || 'Guest';
}

function beginOnlineRequest() {
    currentGuestName = getGuestName();
    onlineNameInput.value = currentGuestName;

    const saved = readOnlineSession();
    onlineToken = saved?.token || crypto.randomUUID();
    saveOnlineSession('');

    if (!socket.connected) socket.connect();
}

function setOnlineStatus(message) {
    onlineStatusElement.textContent = message;
}

let matchNoticeTimer = null;
function showMatchFoundNotice(yourName, opponentName, color) {
    const safeYourName = String(yourName || 'You');
    const safeOpponentName = String(opponentName || 'Your opponent');
    const colorName = color === 'b' ? 'Black' : 'White';
    matchFoundNotice.textContent = `Opponent found! ${safeYourName} vs ${safeOpponentName} · You are ${colorName}.`;
    matchFoundNotice.hidden = false;
    matchFoundNotice.classList.remove('match-found-notice-visible');
    requestAnimationFrame(() => matchFoundNotice.classList.add('match-found-notice-visible'));
    if (matchNoticeTimer) clearTimeout(matchNoticeTimer);
    matchNoticeTimer = setTimeout(() => {
        matchFoundNotice.classList.remove('match-found-notice-visible');
        setTimeout(() => { matchFoundNotice.hidden = true; }, 250);
    }, 6500);
    setOnlineStatus(`Opponent found: ${safeOpponentName}. You are playing ${colorName}.`);
}

function setLobbyBusy(busy) {
    findMatchButton.disabled = busy;
    createRoomButton.disabled = busy;
    joinRoomButton.disabled = busy;
}

const engineWorker = new Worker(
    new URL('./chess-engine-worker.js', import.meta.url),
    { type: 'module' }
);

if (!boardElement) {
    throw new Error('Could not find the chessboard element.');
}

/* SOUND EFFECTS */

function playMoveSound(move) {
    try {
        audioContext ??= new (
            window.AudioContext || window.webkitAudioContext
        )();

        if (audioContext.state === 'suspended') {
            audioContext.resume();
        }

        const now = audioContext.currentTime;
        const captured = Boolean(move.captured);
        const check = move.san.includes('+') || move.san.includes('#');

        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();

        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(
            captured ? 190 : 330, now
        );
        oscillator.frequency.exponentialRampToValueAtTime(
            captured ? 110 : 220, now + 0.09
        );

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.12, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

        oscillator.connect(gain);
        gain.connect(audioContext.destination);

        oscillator.start(now);
        oscillator.stop(now + 0.14);

        if (check) {
            const second = audioContext.createOscillator();
            const secondGain = audioContext.createGain();

            second.type = 'sine';
            second.frequency.value = 520;

            secondGain.gain.setValueAtTime(0.0001, now + 0.15);
            secondGain.gain.exponentialRampToValueAtTime(
                0.09, now + 0.17
            );
            secondGain.gain.exponentialRampToValueAtTime(
                0.0001, now + 0.35
            );

            second.connect(secondGain);
            secondGain.connect(audioContext.destination);

            second.start(now + 0.15);
            second.stop(now + 0.36);
        }
    } catch (error) {
        console.warn('Sound could not be played:', error);
    }
}

function playNoticeSound(kind = 'notice') {
    try {
        audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
        if (audioContext.state === 'suspended') audioContext.resume();
        const now = audioContext.currentTime;
        const notes = kind === 'end' ? [660, 880, 1040]
            : kind === 'leave' ? [440, 300]
            : [560, 740];
        notes.forEach((frequency, index) => {
            const oscillator = audioContext.createOscillator();
            const gain = audioContext.createGain();
            const start = now + index * 0.13;
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(frequency, start);
            gain.gain.setValueAtTime(0.0001, start);
            gain.gain.exponentialRampToValueAtTime(0.10, start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
            oscillator.connect(gain);
            gain.connect(audioContext.destination);
            oscillator.start(start);
            oscillator.stop(start + 0.17);
        });
    } catch (error) {
        console.warn('Notification sound could not be played:', error);
    }
}

function showResult(title, detail, sound = true) {
    if (resultShown) return;
    resultShown = true;
    gameStarted = false;
    resultTitle.textContent = title;
    resultDetail.textContent = detail;
    resultModal.hidden = false;
    if (sound) playNoticeSound('end');
}

function getDrawReason() {
    if (chess.isStalemate()) return 'The player to move has no legal moves, but their king is not in check.';
    if (chess.isThreefoldRepetition()) return 'The same position occurred three times.';
    if (chess.isInsufficientMaterial()) return 'Neither side has enough material to force checkmate.';
    if (chess.isDrawByFiftyMoves()) return 'The fifty-move rule was reached.';
    return 'The game ended in a draw.';
}

function maybeShowGameResult() {
    if (!chess.isGameOver() || resultShown) return;
    if (chess.isDraw()) {
        showResult('It’s a draw!', getDrawReason());
        return;
    }
    if (chess.isCheckmate()) {
        if (gameMode === 'online') {
            const won = chess.turn() !== playerColor;
            showResult(won ? 'You win!' : 'You lost.', won
                ? 'Checkmate. Your opponent has no legal move.'
                : 'Checkmate. Your king has been checkmated.');
        } else if (gameMode === 'local') {
            const winner = chess.turn() === 'w' ? 'Black' : 'White';
            showResult(`${winner} wins!`, `Checkmate. ${winner} has won the game.`);
        } else {
            const won = chess.turn() === 'b';
            showResult(won ? 'You win!' : 'The computer wins.', won
                ? 'Checkmate. The computer has no legal move.'
                : 'Checkmate. The computer has won this game.');
        }
    }
}

function returnToWelcome() {
    backToMenuButton.hidden = true;
    if (onlineSearching) socket.emit('cancel-matchmaking');
    if (onlineMode) socket.emit('leave-room');
    clearOnlineSession();
    if (computerTimer) clearTimeout(computerTimer);
    engineRequestId++;
    computerTimer = null;
    onlineMode = false;
    onlineSearching = false;
    movePending = false;
    gameStarted = false;
    onlineTurn = 'w';
    onlineClockOffset = 0;
    resultShown = false;
    resultModal.hidden = true;
    gameScreen.hidden = true;
    welcomeScreen.hidden = false;
    setLobbyBusy(false);
    leaveOnlineButton.hidden = true;
    roomDetailsElement.hidden = true;
    setOnlineStatus('Choose a game mode to begin.');
}

function launchMode(mode, onlineAction = 'room') {
    const savedSession = mode === 'online' ? readOnlineSession() : null;
    gameMode = mode;
    currentGuestName = (welcomeNameInput.value.trim().replace(/[<>]/g, '').slice(0, 18) || 'Guest');
    onlineNameInput.value = currentGuestName;
    welcomeScreen.hidden = true;
    gameScreen.hidden = false;
    backToMenuButton.hidden = false;
    modeNameElement.textContent = mode === 'computer' ? 'PLAYING THE COMPUTER'
        : mode === 'local' ? 'TWO PLAYERS · ONE DEVICE' : 'ONLINE MULTIPLAYER';
    document.getElementById('online-panel').hidden = mode !== 'online';
    randomMatchControls.hidden = mode !== 'online' || onlineAction !== 'random';
    privateRoomControls.hidden = mode !== 'online' || onlineAction !== 'room';
    onlinePanelTitle.textContent = onlineAction === 'random' ? 'Find a random player' : 'Play in a private room';
    difficultySelect.closest('.panel').hidden = mode !== 'computer';
    startNewGame(mode);
    if (mode === 'online') {
        setOnlineStatus(onlineAction === 'random'
            ? 'Searching for another player. Keep this page open while you wait.'
            : 'Create a private room or join with a room code.');
        const saved = savedSession;
        if (saved?.token && saved?.code) {
            onlineToken = saved.token;
            sessionStorage.setItem(ONLINE_SESSION_KEY, JSON.stringify(saved));
            currentGuestName = saved.name || currentGuestName;
            onlineNameInput.value = currentGuestName;
            onlineMode = true;
            onlineRoomStatus = 'paused';
            leaveOnlineButton.hidden = false;
            leaveOnlineButton.textContent = 'Leave online game';
            setOnlineStatus('Reconnecting to your previous online game...');
            socket.connect();
        }
    }
}

/* CLOCK */

function formatTime(milliseconds) {
    const totalSeconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;

    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function getCurrentTimes() {
    if (onlineMode) {
        const elapsed = onlineClockSnapshot.activeSince && gameStarted
            ? Math.max(0, Date.now() + onlineClockOffset - onlineClockSnapshot.activeSince)
            : 0;
        return {
            white: (onlineClockSnapshot.clocks.w || 0) + (onlineTurn === 'w' ? elapsed : 0),
            black: (onlineClockSnapshot.clocks.b || 0) + (onlineTurn === 'b' ? elapsed : 0)
        };
    }

    if (!gameStarted || onlineSearching) return { white: whiteTime, black: blackTime };
    const elapsed = Date.now() - turnStartedAt;
    const activeColor = chess.turn();
    return {
        white: whiteTime + (activeColor === 'w' ? elapsed : 0),
        black: blackTime + (activeColor === 'b' ? elapsed : 0)
    };
}

function commitActiveClock() {
    const elapsed = Date.now() - turnStartedAt;

    if (chess.turn() === 'w') {
        whiteTime += elapsed;
    } else {
        blackTime += elapsed;
    }

    turnStartedAt = Date.now();
}

function updateClocks() {
    const times = getCurrentTimes();
    const activeColor = gameStarted ? (onlineMode ? onlineTurn : chess.turn()) : null;

    // The board rotates for a Black online player, so the clocks must rotate too.
    if (boardFlipped) {
        blackClockElement.textContent = formatTime(times.white);
        whiteClockElement.textContent = formatTime(times.black);
        blackBoardLabel.classList.toggle('is-active', activeColor === 'w');
        whiteBoardLabel.classList.toggle('is-active', activeColor === 'b');
    } else {
        whiteClockElement.textContent = formatTime(times.white);
        blackClockElement.textContent = formatTime(times.black);
        blackBoardLabel.classList.toggle('is-active', activeColor === 'b');
        whiteBoardLabel.classList.toggle('is-active', activeColor === 'w');
    }
}

function startClockDisplay() {
    if (clockInterval) clearInterval(clockInterval);

    clockInterval = setInterval(updateClocks, 250);
    updateClocks();
}

/* BOARD */

function squareAtDisplayPosition(row, col) {
    const rank = boardFlipped ? row + 1 : 8 - row;
    const fileIndex = boardFlipped ? 7 - col : col;
    return `${files[fileIndex]}${rank}`;
}

function createBoard() {
    boardElement.innerHTML = '';

    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const squareName = squareAtDisplayPosition(row, col);
            const square = document.createElement('button');

            square.type = 'button';
            square.className = `square ${(
                Number(squareName[1]) + files.indexOf(squareName[0])
            ) % 2 === 0 ? 'light' : 'dark'}`;
            square.dataset.square = squareName;
            square.setAttribute('role', 'gridcell');
            square.addEventListener('click', () => handleSquareClick(squareName));
            boardElement.appendChild(square);
        }
    }
}

function renderBoard() {
    const legalMoves = selectedSquare
        ? chess.moves({ square: selectedSquare, verbose: true })
        : [];
    legalTargets = legalMoves.map(move => move.to);

    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const squareName = squareAtDisplayPosition(row, col);
            const squareElement = boardElement.querySelector(
                `[data-square="${squareName}"]`
            );
            const piece = chess.get(squareName);
            if (!squareElement) continue;

            squareElement.innerHTML = '';
            squareElement.classList.remove(
                'selected', 'legal', 'has-piece', 'last-move',
                'in-check', 'capture-target'
            );

            if (piece) {
                const pieceElement = document.createElement('span');
                pieceElement.className =
                    `piece ${piece.color === 'w' ? 'white-piece' : 'black-piece'}`;
                pieceElement.textContent = pieceSymbols[piece.color][piece.type];
                squareElement.appendChild(pieceElement);
                squareElement.setAttribute(
                    'aria-label',
                    `${piece.color === 'w' ? 'White' : 'Black'} ${piece.type} on ${squareName}`
                );
            } else {
                squareElement.setAttribute('aria-label', `Empty square ${squareName}`);
            }

            if (col === 0) {
                const rankLabel = document.createElement('span');
                rankLabel.className = 'coord rank';
                rankLabel.textContent = squareName[1];
                squareElement.appendChild(rankLabel);
            }

            if (row === 7) {
                const fileLabel = document.createElement('span');
                fileLabel.className = 'coord file';
                fileLabel.textContent = squareName[0];
                squareElement.appendChild(fileLabel);
            }

            if (squareName === selectedSquare) squareElement.classList.add('selected');

            if (legalTargets.includes(squareName)) {
                squareElement.classList.add('legal');
                if (piece) {
                    squareElement.classList.add('has-piece');
                    if (piece.color !== chess.turn()) {
                        squareElement.classList.add('capture-target');
                    }
                }
            }

            if (lastMove && (
                squareName === lastMove.from || squareName === lastMove.to
            )) {
                squareElement.classList.add('last-move');
            }
        }
    }

    highlightKingInCheck();
}

function highlightKingInCheck() {
    if (!chess.isCheck()) return;

    const position = chess.board();
    const kingColor = chess.turn();

    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const piece = position[row][col];

            if (piece && piece.type === 'k' && piece.color === kingColor) {
                const squareName = `${files[col]}${8 - row}`;

                boardElement.querySelector(
                    `[data-square="${squareName}"]`
                )?.classList.add('in-check');

                return;
            }
        }
    }
}

/* PLAYER MOVES */

function canControlCurrentTurn() {
    if (chess.isGameOver() || movePending || onlineSearching) return false;
    if (onlineMode) {
        return onlineRoomStatus === 'active' && chess.turn() === playerColor;
    }
    if (gameMode === 'local') return true;
    if (gameMode === 'online') return false;
    return !computerThinking && chess.turn() === 'w';
}

function handleSquareClick(squareName) {
    if (!canControlCurrentTurn()) return;

    const controlledColor = onlineMode ? playerColor : (gameMode === 'local' ? chess.turn() : 'w');
    const piece = chess.get(squareName);

    if (piece && piece.color === controlledColor) {
        selectedSquare = selectedSquare === squareName ? null : squareName;
        renderEverything();
        return;
    }

    if (selectedSquare) {
        const moves = chess.moves({ square: selectedSquare, verbose: true });
        const chosenMove = moves.find(move => move.to === squareName);
        if (chosenMove) {
            makePlayerMove(selectedSquare, squareName, chosenMove);
        } else {
            hintElement.textContent =
                'That move is not legal. Choose a highlighted destination.';
        }
    }
}

function makePlayerMove(from, to, details) {
    let promotion = 'q';

    if (details.flags.includes('p')) {
        const answer = window.prompt(
            'Promote to queen (q), rook (r), bishop (b), or knight (n):',
            'q'
        );

        promotion = ['q', 'r', 'b', 'n'].includes(
            (answer || 'q').toLowerCase()
        ) ? answer.toLowerCase() : 'q';
    }

    if (onlineMode) {
        if (movePending || onlineRoomStatus !== 'active') return;
        movePending = true;
        selectedSquare = null;
        setOnlineStatus('Sending your move to the game server...');
        socket.emit('make-move', { from, to, promotion });
        renderEverything();
        return;
    }

    commitActiveClock();

    const move = chess.move({ from, to, promotion });

    if (!move) {
        turnStartedAt = Date.now();
        return;
    }

    playMoveSound(move);

    lastMove = move;
    selectedSquare = null;

    renderEverything();

    if (!chess.isGameOver() && gameMode === 'computer') {
        startComputerTurn();
    }
    maybeShowGameResult();
}

/* COMPUTER WORKER */

function startComputerTurn() {
    if (gameMode !== 'computer' || chess.isGameOver()) return;
    if (computerTimer) clearTimeout(computerTimer);

    computerThinking = true;

    computerStateElement.textContent = 'Thinking';
    humanStateElement.textContent = 'Waiting';

    hintElement.textContent =
        'The computer is considering its next move...';

    updateStatus();

    const requestId = ++engineRequestId;

    computerTimer = setTimeout(() => {
        engineWorker.postMessage({
            id: requestId,
            fen: chess.fen(),
            difficulty: Number(difficultySelect?.value || 4)
        });
    }, 200);
}

engineWorker.onmessage = event => {
    const { id, move, error } = event.data;

    // Ignore an answer from an older game or an outdated request.
    if (id !== engineRequestId || onlineMode) return;

    if (error) {
        console.error('Computer engine error:', error);
    }

    if (move && !chess.isGameOver() && chess.turn() === 'b') {
        commitActiveClock();

        const playedMove = chess.move({
            from: move.from,
            to: move.to,
            promotion: move.promotion || 'q'
        });

        if (playedMove) {
            lastMove = playedMove;
            playMoveSound(playedMove);
        }
    }

    computerThinking = false;
    computerTimer = null;
    selectedSquare = null;

    turnStartedAt = Date.now();
    renderEverything();
};

/* STATUS */

function updateOnlineLabels() {
    if (!onlineMode && gameMode === 'online') {
        opponentNameElement.textContent = 'Waiting for opponent · Black';
        youNameElement.textContent = `${currentGuestName} · White`;
        opponentLabelElement.textContent = 'OPPONENT';
        youLabelElement.textContent = 'YOUR GUEST NAME';
        opponentPieceElement.textContent = '♚';
        youPieceElement.textContent = '♔';
        blackPlayerLabel.textContent = 'BLACK · OPPONENT';
        whitePlayerLabel.textContent = `WHITE · ${currentGuestName.toUpperCase()}`;
        return;
    }
    if (!onlineMode && gameMode === 'local') {
        opponentNameElement.textContent = 'Player 2 · Black';
        youNameElement.textContent = 'Player 1 · White';
        opponentLabelElement.textContent = 'BLACK PIECES';
        youLabelElement.textContent = 'WHITE PIECES';
        opponentPieceElement.textContent = '♚';
        youPieceElement.textContent = '♔';
        blackPlayerLabel.textContent = 'BLACK · PLAYER 2';
        whitePlayerLabel.textContent = 'WHITE · PLAYER 1';
        return;
    }
    if (!onlineMode) {
        opponentNameElement.textContent = 'Computer · Black';
        youNameElement.textContent = 'You · White';
        opponentLabelElement.textContent = 'YOUR OPPONENT';
        youLabelElement.textContent = 'YOU ARE PLAYING';
        opponentPieceElement.textContent = '♚';
        youPieceElement.textContent = '♔';
        blackPlayerLabel.textContent = 'BLACK · COMPUTER';
        whitePlayerLabel.textContent = 'WHITE · YOU';
        return;
    }

    const opponentColor = playerColor === 'w' ? 'b' : 'w';
    const you = onlinePlayers[playerColor];
    const opponent = onlinePlayers[opponentColor];
    const youColorName = playerColor === 'w' ? 'White' : 'Black';
    const opponentColorName = opponentColor === 'w' ? 'White' : 'Black';

    youNameElement.textContent = `${you?.name || currentGuestName} · ${youColorName}`;
    opponentNameElement.textContent = `${opponent?.name || 'Waiting for player'} · ${opponentColorName}`;
    opponentLabelElement.textContent = 'YOUR OPPONENT';
    youLabelElement.textContent = 'YOU ARE PLAYING';
    opponentPieceElement.textContent = opponentColor === 'w' ? '♔' : '♚';
    youPieceElement.textContent = playerColor === 'w' ? '♔' : '♚';
    if (playerColor === 'b') {
        blackPlayerLabel.textContent = 'WHITE · OPPONENT';
        whitePlayerLabel.textContent = 'BLACK · YOU';
    } else {
        blackPlayerLabel.textContent = 'BLACK · OPPONENT';
        whitePlayerLabel.textContent = 'WHITE · YOU';
    }
}

function updateStatus() {
    if (onlineMode) {
        updateOnlineLabels();

        let message = '';
        let detail = '';
        const opponentColor = playerColor === 'w' ? 'b' : 'w';
        const opponentName = onlinePlayers[opponentColor]?.name || 'Your opponent';

        if (chess.isCheckmate()) {
            message = chess.turn() === playerColor
                ? 'Checkmate — your opponent wins.'
                : 'Checkmate — you win!';
            detail = 'The game is over.';
        } else if (chess.isDraw()) {
            message = 'Draw.';
            detail = 'The online game has ended in a draw.';
        } else if (onlineRoomStatus === 'waiting') {
            message = 'Waiting for an opponent';
            detail = 'Share your private room code, or wait for another player to join.';
        } else if (onlineRoomStatus === 'paused') {
            message = 'Connection paused';
            detail = 'A player disconnected. The clocks are paused while they reconnect.';
        } else if (onlineRoomStatus === 'left') {
            message = 'Opponent left the game';
            detail = 'Start a new game or leave the online room to return to the computer opponent.';
        } else if (onlineRoomStatus === 'active' && chess.isCheck()) {
            message = chess.turn() === playerColor
                ? 'Your king is in check.'
                : `${opponentName}'s king is in check.`;
            detail = 'The checked king must be protected.';
        } else if (onlineRoomStatus === 'active' && chess.turn() === playerColor) {
            message = `Your turn — ${youNameElement.textContent.split(' · ').pop()}`;
            detail = 'Choose one of your pieces.';
        } else if (onlineRoomStatus === 'active') {
            message = `${opponentName} to move`;
            detail = 'Waiting for your opponent to make a move.';
        } else {
            message = 'Online game';
            detail = 'Connected to the multiplayer server.';
        }

        statusElement.textContent = message;
        statusDetailElement.textContent = detail;
        humanStateElement.textContent =
            onlineRoomStatus === 'active' && chess.turn() === playerColor
                ? 'Your turn'
                : 'Waiting';
        computerStateElement.textContent =
            onlineRoomStatus === 'active' && chess.turn() !== playerColor
                ? 'Their turn'
                : onlineRoomStatus === 'paused' ? 'Reconnecting' : 'Waiting';
        document.getElementById('status-lamp').style.background =
            chess.isGameOver() ? '#c78b65'
                : onlineRoomStatus === 'paused' ? '#d2a45f' : '#a9bd85';
        difficultySelect.disabled = true;
        return;
    }

    updateOnlineLabels();
    difficultySelect.disabled = gameMode !== 'computer';
    let message;
    let detail;

    if (gameMode === 'online' && !onlineMode) {
        message = onlineSearching ? 'Finding an opponent...' : 'Ready to play online';
        detail = onlineSearching ? 'Keep this page open while matchmaking looks for another player.' : 'Choose an online option to begin.';
        statusElement.textContent = message;
        statusDetailElement.textContent = detail;
        humanStateElement.textContent = 'Ready';
        computerStateElement.textContent = onlineSearching ? 'Searching' : 'Waiting';
        document.getElementById('status-lamp').style.background = '#d2a45f';
        return;
    }

    if (gameMode === 'local') {
        const turnName = chess.turn() === 'w' ? 'White · Player 1' : 'Black · Player 2';
        let message = chess.isCheck() ? `${chess.turn() === 'w' ? 'White' : 'Black'} is in check.` : `${turnName} to move`;
        let detail = chess.isCheck() ? 'Protect your king before making another move.' : 'Pass the device to the player whose pieces are highlighted.';
        if (chess.isGameOver()) {
            message = chess.isDraw() ? 'Draw.' : `${chess.turn() === 'w' ? 'Black' : 'White'} wins by checkmate.`;
            detail = 'The game has finished.';
        }
        statusElement.textContent = message;
        statusDetailElement.textContent = detail;
        humanStateElement.textContent = chess.turn() === 'w' && !chess.isGameOver() ? 'Your turn' : 'Waiting';
        computerStateElement.textContent = chess.turn() === 'b' && !chess.isGameOver() ? 'Your turn' : 'Waiting';
        document.getElementById('status-lamp').style.background = chess.isGameOver() ? '#c78b65' : '#a9bd85';
        return;
    }

    if (chess.isCheckmate()) {
        message = chess.turn() === 'w'
            ? 'Checkmate — Black wins.'
            : 'Checkmate — White wins.';
        detail = 'The game is over.';
    } else if (chess.isStalemate()) {
        message = 'Draw — stalemate.';
        detail = 'No legal moves are available.';
    } else if (chess.isDraw()) {
        message = 'Draw.';
        detail = 'The game has ended in a draw.';
    } else if (computerThinking) {
        message = 'Computer is thinking...';
        detail = 'Black is choosing a move.';
    } else if (chess.isCheck()) {
        message = chess.turn() === 'w'
            ? 'Your king is in check.'
            : 'Black is in check.';
        detail = 'The checked king must be protected.';
    } else {
        message = chess.turn() === 'w' ? 'Your turn — White' : 'Black to move';
        detail = chess.turn() === 'w'
            ? 'Choose one of your white pieces.'
            : 'The computer is preparing its move.';
    }

    statusElement.textContent = message;
    statusDetailElement.textContent = detail;
    humanStateElement.textContent =
        chess.turn() === 'w' && !chess.isGameOver() ? 'Your turn' : 'Waiting';
    computerStateElement.textContent = computerThinking
        ? 'Thinking'
        : chess.turn() === 'b' && !chess.isGameOver() ? 'Your turn' : 'Waiting';
    document.getElementById('status-lamp').style.background =
        chess.isGameOver() ? '#c78b65' : '#a9bd85';
}

/* MOVE HISTORY */

function renderHistory() {
    const history = chess.history();
    const rows = [];

    for (let i = 0; i < history.length; i += 2) {
        rows.push({
            number: Math.floor(i / 2) + 1,
            white: history[i] || '',
            black: history[i + 1] || ''
        });
    }

    if (!rows.length) {
        historyElement.innerHTML =
            '<p class="empty-history">Your moves will appear here.</p>';
    } else {
        const table = document.createElement('table');
        table.className = 'history-table';

        table.innerHTML =
            '<thead><tr><th>#</th><th>White</th><th>Black</th></tr></thead>';

        const body = document.createElement('tbody');

        rows.forEach(row => {
            const tr = document.createElement('tr');

            [row.number, row.white, row.black].forEach(value => {
                const td = document.createElement('td');
                td.textContent = value;
                tr.appendChild(td);
            });

            body.appendChild(tr);
        });

        table.appendChild(body);
        historyElement.innerHTML = '';
        historyElement.appendChild(table);
    }

    const fullMoves = Math.ceil(history.length / 2);

    moveCountElement.textContent =
        `${fullMoves} ${fullMoves === 1 ? 'MOVE' : 'MOVES'}`;

    undoButton.disabled =
        onlineMode || history.length === 0 || computerThinking;
}

/* RENDER EVERYTHING */

function updateHint() {
    if (onlineMode) {
        if (chess.isGameOver()) {
            hintElement.textContent = 'This online game has finished.';
        } else if (onlineRoomStatus === 'waiting') {
            hintElement.textContent = 'Waiting for another player to join the room.';
        } else if (onlineRoomStatus === 'paused') {
            hintElement.textContent = 'The game is paused while a player reconnects.';
        } else if (onlineRoomStatus === 'left') {
            hintElement.textContent = 'Your opponent left. Start a new game to play again.';
        } else if (movePending) {
            hintElement.textContent = 'Sending your move to the server...';
        } else if (onlineRoomStatus === 'active' && chess.turn() === playerColor) {
            hintElement.textContent = selectedSquare
                ? 'Choose a highlighted square to move your piece.'
                : 'Your turn. Select one of your pieces.';
        } else {
            hintElement.textContent = 'Waiting for your opponent to move.';
        }
        return;
    }

    if (gameMode === 'local') {
        hintElement.textContent = chess.isGameOver()
            ? 'The game has finished. Return to the menu to choose another mode.'
            : `${chess.turn() === 'w' ? 'White' : 'Black'} to move. Select a piece of that colour.`;
    } else if (gameMode === 'online' && !onlineMode && !onlineSearching) {
        hintElement.textContent = 'Choose an online option to begin.';
    } else if (onlineSearching) {
        hintElement.textContent = 'Looking for another player online...';
    } else if (chess.isGameOver()) {
        hintElement.textContent = 'This game has finished. Start a new game to play again.';
    } else if (computerThinking) {
        hintElement.textContent = 'The computer is considering its next move...';
    } else if (selectedSquare) {
        hintElement.textContent = 'Choose a highlighted square to move your piece.';
    } else {
        hintElement.textContent = 'Select one of your white pieces to see its legal moves.';
    }
}

function renderEverything() {
    renderBoard();
    updateStatus();
    renderHistory();
    updateHint();
    updateClocks();
    maybeShowGameResult();
}

/* ONLINE MULTIPLAYER */

function prepareForOnlineRequest() {
    engineRequestId++;
    if (computerTimer) clearTimeout(computerTimer);
    computerTimer = null;
    computerThinking = false;
    selectedSquare = null;
    movePending = false;
}

function applyOnlineGameState(state) {
    const previousServerMoveCount = lastServerMoveCount;
    const previousRoomStatus = onlineRoomStatus;
    const nextColor = state.viewerColor === 'b' ? 'b' : 'w';
    const nextFlip = nextColor === 'b';

    prepareForOnlineRequest();
    onlineMode = true;
    gameMode = 'online';
    onlineSearching = false;
    playerColor = nextColor;
    onlineRoomStatus = state.status;
    if (previousRoomStatus === 'active' && state.status === 'paused') {
        playNoticeSound('leave');
    }
    onlinePlayers = state.players || { w: null, b: null };
    onlineClockSnapshot = {
        clocks: state.clocks || { w: 0, b: 0 },
        activeSince: state.activeSince || 0
    };
    onlineTurn = state.turn === 'b' ? 'b' : 'w';
    onlineClockOffset = (Number(state.serverNow) || Date.now()) - Date.now();
    gameStarted = state.status === 'active';

    if (boardFlipped !== nextFlip) {
        boardFlipped = nextFlip;
        createBoard();
    }

    chess.reset();
    for (const move of state.moves || []) {
        try {
            chess.move({
                from: move.from,
                to: move.to,
                promotion: move.promotion || 'q'
            });
        } catch (error) {
            console.error('Could not replay a server move:', move, error);
            setOnlineStatus('A game update could not be read. Reconnecting to the room...');
            return;
        }
    }

    const playedMoves = chess.history({ verbose: true });
    lastMove = playedMoves.length ? playedMoves[playedMoves.length - 1] : null;
    if (previousServerMoveCount !== null && playedMoves.length > previousServerMoveCount && lastMove) {
        playMoveSound(lastMove);
    }
    lastServerMoveCount = playedMoves.length;
    selectedSquare = null;
    movePending = false;
    currentGuestName = onlinePlayers[playerColor]?.name || currentGuestName;
    onlineToken = readOnlineSession()?.token || onlineToken;
    saveOnlineSession(state.code);

    roomCodeDisplay.textContent = state.code || '------';
    roomDetailsElement.hidden = !state.private;
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Leave online game';
    setLobbyBusy(true);

    if (state.status === 'waiting') {
        setOnlineStatus(state.private
            ? 'Your private room is ready. Share the code with the person you want to play.'
            : 'You are in the room. Waiting for another player to connect...');
    } else if (state.status === 'paused') {
        setOnlineStatus('A player disconnected. The game is paused while they reconnect.');
    } else if (state.status === 'finished') {
        setOnlineStatus('This online game has finished.');
    } else {
        const opponentColor = playerColor === 'w' ? 'b' : 'w';
        const opponentName = onlinePlayers[opponentColor]?.name || 'Your opponent';
        setOnlineStatus(`Connected with ${opponentName}. You are playing ${playerColor === 'w' ? 'White' : 'Black'}.`);
    }

    engineNoteElement.textContent = 'Online multiplayer connected';
    renderEverything();
}

findMatchButton.addEventListener('click', () => {
    if (onlineMode || onlineSearching) return;
    prepareForOnlineRequest();
    beginOnlineRequest();
    onlineSearching = true;
    setLobbyBusy(true);
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Cancel matchmaking';
    setOnlineStatus('Looking for another player...');
    renderEverything();
    socket.emit('find-match', { name: currentGuestName, token: onlineToken });
});

createRoomButton.addEventListener('click', () => {
    if (onlineMode || onlineSearching) return;
    prepareForOnlineRequest();
    beginOnlineRequest();
    onlineSearching = true;
    setLobbyBusy(true);
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Cancel room creation';
    setOnlineStatus('Creating your private room...');
    renderEverything();
    socket.emit('create-room', { name: currentGuestName, token: onlineToken });
});

joinRoomButton.addEventListener('click', () => {
    if (onlineMode || onlineSearching) return;
    const code = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length !== 6) {
        setOnlineStatus('Enter the complete 6-character room code.');
        return;
    }

    prepareForOnlineRequest();
    beginOnlineRequest();
    onlineSearching = true;
    setLobbyBusy(true);
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Cancel joining';
    setOnlineStatus(`Joining room ${code}...`);
    renderEverything();
    socket.emit('join-room', { name: currentGuestName, token: onlineToken, code });
});

roomCodeInput.addEventListener('input', () => {
    roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
});

copyRoomCodeButton.addEventListener('click', async () => {
    const code = roomCodeDisplay.textContent;
    if (!code || code === '------') return;
    try {
        await navigator.clipboard.writeText(code);
        setOnlineStatus(`Room code ${code} copied.`);
    } catch {
        setOnlineStatus(`Your room code is ${code}. Select and copy it to share.`);
    }
});

socket.on('connect', () => {
    const saved = readOnlineSession();
    if (saved?.token && saved?.code) {
        onlineToken = saved.token;
        currentGuestName = saved.name || 'Guest';
        onlineNameInput.value = currentGuestName;
        socket.emit('resume-room', saved);
        setOnlineStatus('Reconnecting to your online game...');
    }
});

socket.on('match-found', data => {
    showMatchFoundNotice(data?.yourName, data?.opponentName, data?.color);
});

socket.on('queue-status', data => {
    onlineSearching = true;
    setLobbyBusy(true);
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Cancel matchmaking';
    setOnlineStatus(data?.message || 'Looking for another player...');
    renderEverything();
});

socket.on('room-created', data => {
    onlineSearching = false;
    onlineMode = true;
    onlineRoomStatus = 'waiting';
    roomDetailsElement.hidden = false;
    roomCodeDisplay.textContent = data.code;
    saveOnlineSession(data.code);
    leaveOnlineButton.hidden = false;
    leaveOnlineButton.textContent = 'Leave online game';
    setLobbyBusy(true);
    setOnlineStatus('Private room created. Share the code with your opponent.');
    renderEverything();
});

socket.on('game-state', applyOnlineGameState);

socket.on('online-error', data => {
    const message = data?.message || 'The online request could not be completed.';
    movePending = false;
    if (!onlineMode) onlineSearching = false;
    setLobbyBusy(onlineMode);
    if (!onlineMode) leaveOnlineButton.hidden = true;
    setOnlineStatus(message);
    renderEverything();
    if (gameMode === 'computer' && !onlineMode && !onlineSearching && chess.turn() === 'b' && !chess.isGameOver()) {
        startComputerTurn();
    }
});

socket.on('opponent-left', data => {
    if (!onlineMode) return;
    onlineRoomStatus = 'left';
    playNoticeSound('leave');
    movePending = false;
    onlineClockSnapshot.activeSince = 0;
    setLobbyBusy(true);
    setOnlineStatus(data?.message || 'Your opponent left the game.');
    renderEverything();
    showResult('Opponent left the game', data?.message || 'Your opponent disconnected. You can return to the menu to start another game.', false);
});

socket.on('disconnect', () => {
    if (onlineMode) {
        onlineRoomStatus = 'paused';
        onlineClockSnapshot.activeSince = 0;
        setOnlineStatus('Connection lost. Trying to reconnect...');
        renderEverything();
    } else if (onlineSearching) {
        setOnlineStatus('Connection lost while searching. Try again when the server is available.');
        onlineSearching = false;
        setLobbyBusy(false);
        leaveOnlineButton.hidden = true;
        renderEverything();
        if (gameMode === 'computer' && chess.turn() === 'b' && !chess.isGameOver()) startComputerTurn();
    }
});

socket.on('connect_error', error => {
    console.error('Could not connect to multiplayer server:', error);
    setOnlineStatus('Could not reach the game server. Make sure the server is running in its own terminal.');
    if (!onlineMode) {
        onlineSearching = false;
        setLobbyBusy(false);
        leaveOnlineButton.hidden = true;
    }
    renderEverything();
    if (gameMode === 'computer' && !onlineMode && !onlineSearching && chess.turn() === 'b' && !chess.isGameOver()) {
        startComputerTurn();
    }
});

function leaveOnlineOrCancelSearch() {
    returnToWelcome();
}

leaveOnlineButton.addEventListener('click', leaveOnlineOrCancelSearch);

/* NEW GAME AND UNDO */

function startNewGame(mode = gameMode) {
    if (onlineSearching) socket.emit('cancel-matchmaking');
    if (onlineMode || onlineSearching) socket.emit('leave-room');
    clearOnlineSession();
    gameMode = mode;
    gameStarted = mode !== 'online';
    onlineTurn = 'w';
    onlineClockOffset = 0;
    resultShown = false;
    resultModal.hidden = true;

    engineRequestId++;
    if (computerTimer) clearTimeout(computerTimer);
    computerTimer = null;
    chess.reset();

    selectedSquare = null;
    legalTargets = [];
    lastMove = null;
    computerThinking = false;
    onlineMode = false;
    onlineSearching = false;
    movePending = false;
    playerColor = 'w';
    onlineRoomStatus = 'offline';
    onlineClockSnapshot = { clocks: { w: 0, b: 0 }, activeSince: 0 };
    onlinePlayers = { w: null, b: null };
    lastServerMoveCount = null;
    boardFlipped = false;

    whiteTime = 0;
    blackTime = 0;
    turnStartedAt = Date.now();

    roomDetailsElement.hidden = true;
    leaveOnlineButton.hidden = true;
    setLobbyBusy(false);
    setOnlineStatus(mode === 'online'
        ? 'Create a private room or join with a room code.'
        : mode === 'local' ? 'Two-player game ready. White moves first.'
        : 'Computer opponent ready. You are White.');
    engineNoteElement.textContent = mode === 'computer' ? 'Computer opponent ready'
        : mode === 'local' ? 'Two players · one device' : 'Choose an online opponent';
    createBoard();
    renderEverything();
}

function undoMove() {
    if (onlineMode || computerThinking || chess.history().length === 0) return;

    engineRequestId++;

    if (computerTimer) clearTimeout(computerTimer);

    computerTimer = null;

    chess.undo();

    if (chess.turn() === 'b' && chess.history().length > 0) {
        chess.undo();
    }

    selectedSquare = null;

    const history = chess.history({ verbose: true });

    lastMove = history.length
        ? history[history.length - 1]
        : null;

    turnStartedAt = Date.now();
    renderEverything();
}

/* BUTTONS AND INITIAL SETUP */

newGameButton.addEventListener('click', () => startNewGame(gameMode));
undoButton.addEventListener('click', undoMove);

for (const button of document.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', () => {
        const mode = button.dataset.mode;
        const onlineAction = button.dataset.onlineAction || 'room';
        launchMode(mode, onlineAction);
        if (mode === 'online' && onlineAction === 'random') {
            findMatchButton.click();
        }
        if (mode === 'online' && onlineAction === 'room') {
            createRoomButton.focus();
        }
    });
}

backToMenuButton.addEventListener('click', returnToWelcome);
resultCloseButton.addEventListener('click', () => { resultModal.hidden = true; });
resultAgainButton.addEventListener('click', () => {
    resultModal.hidden = true;
    if (gameMode === 'online') returnToWelcome();
    else startNewGame(gameMode);
});

difficultySelect.addEventListener('change', () => {
    engineNoteElement.textContent = 'Computer opponent ready';
});

createBoard();
renderEverything();
startClockDisplay();
welcomeScreen.hidden = false;
gameScreen.hidden = true;
const savedOnlineSession = readOnlineSession();
if (savedOnlineSession?.token && savedOnlineSession?.code) {
    welcomeNameInput.value = savedOnlineSession.name || 'Guest';
    onlineNameInput.value = savedOnlineSession.name || 'Guest';
    // Reconnection is started only after the player selects Online from the welcome screen.
}
