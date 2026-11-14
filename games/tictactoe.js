// Tic-Tac-Toe authoritative server-side engine
'use strict';
const crypto = require('crypto');

const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // cols
  [0, 4, 8], [2, 4, 6]             // diags
];

function createGame(players, options = {}) {
  // players: array of 2 usernames
  if (players.length !== 2) throw new Error('Tic-Tac-Toe requires exactly 2 players');

  // Randomly assign X and O
  const shuffled = [...players];
  if (crypto.randomInt(0, 2) === 1) shuffled.reverse();
  const playerX = shuffled[0];
  const playerO = shuffled[1];

  return {
    gameType: 'tictactoe',
    players: [playerX, playerO],
    playerSymbols: { [playerX]: 'X', [playerO]: 'O' },
    board: Array(9).fill(null), // null, 'X', or 'O'
    turn: playerX, // X always goes first
    winner: null,  // 'X', 'O', 'draw', or username
    winningLine: null,
    isOver: false,
    bestOf3: Boolean(options.bestOf3),
    scores: { [playerX]: 0, [playerO]: 0 },
    round: 1,
    history: []
  };
}

function checkWinner(board) {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], line };
    }
  }
  if (board.every(cell => cell !== null)) {
    return { winner: 'draw', line: null };
  }
  return null;
}

function getLegalMoves(state) {
  if (state.isOver) return [];
  const moves = [];
  for (let i = 0; i < 9; i++) {
    if (state.board[i] === null) moves.push(i);
  }
  return moves;
}

function applyMove(state, username, move) {
  if (state.isOver) throw new Error('Game is already over');
  if (state.turn !== username) throw new Error('Not your turn');

  const cell = parseInt(move?.cell !== undefined ? move.cell : move, 10);
  if (isNaN(cell) || cell < 0 || cell > 8) throw new Error('Invalid cell');
  if (state.board[cell] !== null) throw new Error('Cell is already occupied');

  const symbol = state.playerSymbols[username];
  state.board[cell] = symbol;
  state.history.push({ username, symbol, cell });

  const result = checkWinner(state.board);
  if (result) {
    if (result.winner === 'draw') {
      state.winner = 'draw';
      state.winningLine = null;
    } else {
      const winningUsername = result.winner === 'X' ? state.players[0] : state.players[1];
      state.winner = winningUsername;
      state.winningLine = result.line;
      state.scores[winningUsername] = (state.scores[winningUsername] || 0) + 1;
    }

    if (state.bestOf3) {
      const p1 = state.players[0];
      const p2 = state.players[1];
      if (state.scores[p1] >= 2 || state.scores[p2] >= 2 || state.round >= 3) {
        state.isOver = true;
        // Overall match winner
        if (state.scores[p1] > state.scores[p2]) state.matchWinner = p1;
        else if (state.scores[p2] > state.scores[p1]) state.matchWinner = p2;
        else state.matchWinner = 'draw';
      } else {
        // Prepare next round
        state.round += 1;
        state.board = Array(9).fill(null);
        state.winningLine = null;
        state.winner = null;
        // Alternate who starts
        state.turn = state.round % 2 === 1 ? state.players[0] : state.players[1];
        return state;
      }
    } else {
      state.isOver = true;
      state.matchWinner = state.winner;
    }
  } else {
    // Switch turn
    state.turn = state.turn === state.players[0] ? state.players[1] : state.players[0];
  }

  return state;
}

function autoPlay(state) {
  if (state.isOver) return state;
  const legal = getLegalMoves(state);
  if (legal.length === 0) return state;
  // Pick random legal move
  const pick = legal[crypto.randomInt(0, legal.length)];
  return applyMove(state, state.turn, pick);
}

function getSanitizedState(state) {
  return {
    gameType: state.gameType,
    players: state.players,
    playerSymbols: state.playerSymbols,
    board: state.board,
    turn: state.turn,
    winner: state.winner,
    matchWinner: state.matchWinner,
    winningLine: state.winningLine,
    isOver: state.isOver,
    bestOf3: state.bestOf3,
    scores: state.scores,
    round: state.round,
    legalMoves: getLegalMoves(state)
  };
}

module.exports = {
  createGame,
  getLegalMoves,
  applyMove,
  autoPlay,
  getSanitizedState
};
