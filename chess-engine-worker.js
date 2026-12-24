import { Chess } from 'chess.js';

const pieceValues = {
    p: 100,
    n: 320,
    b: 335,
    r: 500,
    q: 900,
    k: 20000
};

let nodes = 0;
let maxNodes = 10000;

function evaluatePosition(game) {
    if (game.isCheckmate()) {
        return game.turn() === 'b' ? -100000 : 100000;
    }

    if (game.isDraw()) return 0;

    const board = game.board();
    let score = 0;

    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const piece = board[row][col];

            if (!piece) continue;

            const value = pieceValues[piece.type];

            const centerDistance =
                Math.abs(3.5 - col) + Math.abs(3.5 - row);

            const centerBonus = (7 - centerDistance) * 3;

            let pieceScore = value + centerBonus;

            // Encourage pawns to advance.
            if (piece.type === 'p') {
                const advancement = piece.color === 'w'
                    ? 6 - row
                    : row - 1;

                pieceScore += advancement * 8;
            }

            score += piece.color === 'b'
                ? pieceScore
                : -pieceScore;
        }
    }

    return score;
}

function moveOrder(move) {
    let score = 0;

    if (move.captured) {
        score += 10 * pieceValues[move.captured]
            - pieceValues[move.piece];
    }

    if (move.promotion) {
        score += pieceValues[move.promotion];
    }

    if (move.san.includes('+')) score += 50;
    if (move.san.includes('#')) score += 100000;

    return score;
}

function minimax(game, depth, alpha, beta, maximizing) {
    nodes++;

    if (
        depth === 0 ||
        game.isGameOver() ||
        nodes >= maxNodes
    ) {
        return evaluatePosition(game);
    }

    const moves = game.moves({ verbose: true });

    moves.sort((a, b) => moveOrder(b) - moveOrder(a));

    if (maximizing) {
        let bestScore = -Infinity;

        for (const move of moves) {
            game.move({
                from: move.from,
                to: move.to,
                promotion: move.promotion || 'q'
            });

            const score = minimax(
                game, depth - 1, alpha, beta, false
            );

            game.undo();

            bestScore = Math.max(bestScore, score);
            alpha = Math.max(alpha, score);

            if (beta <= alpha || nodes >= maxNodes) break;
        }

        return bestScore;
    }

    let bestScore = Infinity;

    for (const move of moves) {
        game.move({
            from: move.from,
            to: move.to,
            promotion: move.promotion || 'q'
        });

        const score = minimax(
            game, depth - 1, alpha, beta, true
        );

        game.undo();

        bestScore = Math.min(bestScore, score);
        beta = Math.min(beta, score);

        if (beta <= alpha || nodes >= maxNodes) break;
    }

    return bestScore;
}

function findBestMove(fen, difficulty) {
    const game = new Chess(fen);
    const moves = game.moves({ verbose: true });

    if (!moves.length) return null;

    if (difficulty === 1) {
        return moves[Math.floor(Math.random() * moves.length)];
    }

    nodes = 0;

    const depth = difficulty === 2 ? 2
        : difficulty === 3 ? 3
            : 4;

    maxNodes = difficulty === 2 ? 1500
        : difficulty === 3 ? 4500
            : 9000;

    moves.sort((a, b) => moveOrder(b) - moveOrder(a));

    let bestMove = moves[0];
    let bestScore = -Infinity;

    for (const move of moves) {
        game.move({
            from: move.from,
            to: move.to,
            promotion: move.promotion || 'q'
        });

        const score = minimax(
            game,
            depth - 1,
            -Infinity,
            Infinity,
            false
        );

        game.undo();

        if (score > bestScore) {
            bestScore = score;
            bestMove = move;
        }

        if (nodes >= maxNodes) break;
    }

    return {
        from: bestMove.from,
        to: bestMove.to,
        promotion: bestMove.promotion || 'q'
    };
}

self.onmessage = event => {
    const { id, fen, difficulty } = event.data;

    try {
        const move = findBestMove(fen, difficulty);

        self.postMessage({ id, move });
    } catch (error) {
        self.postMessage({
            id,
            error: error.message
        });
    }
};