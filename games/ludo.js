// Classic Ludo Authoritative Server Engine
'use strict';
const crypto = require('crypto');

// Colors and starting offsets on the 52-square global board
// Track length = 52 squares (0 to 51)
// Home run length = 5 squares (steps 51 to 55), Step 56 is Goal
const PLAYER_CONFIG = [
  { color: 'red', startPos: 0 },
  { color: 'green', startPos: 13 },
  { color: 'yellow', startPos: 26 },
  { color: 'blue', startPos: 39 }
];

// Safe global track positions (8 safe squares on standard board)
// 0, 13, 26, 39 (start squares) and 8, 21, 34, 47 (star squares)
const SAFE_GLOBAL_POSITIONS = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

function getGlobalPosition(playerIndex, steps) {
  if (steps < 0 || steps >= 51) return null; // In base or in home stretch
  const start = PLAYER_CONFIG[playerIndex].startPos;
  return (start + steps) % 52;
}

function createGame(players) {
  if (players.length < 2 || players.length > 4) {
    throw new Error('Ludo requires 2 to 4 players');
  }

  // Assign players to colors
  // If 2 players, use opposite colors (Red & Yellow: indices 0 & 2) for classic balance
  const assigned = [];
  if (players.length === 2) {
    assigned.push({ username: players[0], index: 0, color: 'red' });
    assigned.push({ username: players[1], index: 2, color: 'yellow' });
  } else {
    players.forEach((p, idx) => {
      assigned.push({ username: p, index: idx, color: PLAYER_CONFIG[idx].color });
    });
  }

  const tokens = {};
  assigned.forEach(p => {
    // 4 tokens per player, steps: -1 means in yard
    tokens[p.username] = [-1, -1, -1, -1];
  });

  return {
    gameType: 'ludo',
    players: assigned.map(p => p.username),
    playerDetails: assigned,
    tokens, // { username: [-1, -1, -1, -1] }
    turnIndex: 0,
    turn: assigned[0].username,
    dice: null,
    consecutiveSixes: 0,
    waitingForMove: false,
    legalTokens: [],
    winner: null,
    isOver: false,
    history: []
  };
}

function getLegalTokens(state, username, roll) {
  if (state.isOver) return [];
  const playerTokens = state.tokens[username];
  if (!playerTokens) return [];

  const legal = [];
  playerTokens.forEach((steps, tokenIdx) => {
    if (steps === -1) {
      // Need a 6 to bring token out to starting square (steps = 0)
      if (roll === 6) legal.push(tokenIdx);
    } else if (steps >= 0 && steps < 56) {
      // Must not overshoot 56 (exact finish required)
      if (steps + roll <= 56) {
        legal.push(tokenIdx);
      }
    }
  });

  return legal;
}

function rollDice(state, username) {
  if (state.isOver) throw new Error('Game is over');
  if (state.turn !== username) throw new Error('Not your turn');
  if (state.waitingForMove) throw new Error('Must move a token first');

  const roll = crypto.randomInt(1, 7); // 1 to 6
  state.dice = roll;

  if (roll === 6) {
    state.consecutiveSixes += 1;
    if (state.consecutiveSixes === 3) {
      // Three consecutive 6s: forfeit turn immediately!
      state.consecutiveSixes = 0;
      state.waitingForMove = false;
      state.legalTokens = [];
      state.history.push({ username, action: 'three_sixes', roll });
      advanceTurn(state);
      return state;
    }
  } else {
    state.consecutiveSixes = 0;
  }

  const legal = getLegalTokens(state, username, roll);
  state.legalTokens = legal;

  if (legal.length === 0) {
    // No legal moves: pass turn immediately (unless rolled 6, but even with 6 if all finished, pass)
    state.waitingForMove = false;
    advanceTurn(state);
  } else if (legal.length === 1) {
    // Auto-move if only 1 legal token!
    state.waitingForMove = false;
    applyMove(state, username, legal[0], roll);
  } else {
    // Wait for player to choose token
    state.waitingForMove = true;
  }

  return state;
}

function applyMove(state, username, tokenIdx, roll = state.dice) {
  if (state.isOver) throw new Error('Game is over');
  if (state.turn !== username) throw new Error('Not your turn');
  if (roll === null) throw new Error('Roll dice first');

  const pTokens = state.tokens[username];
  if (!pTokens || pTokens[tokenIdx] === undefined) throw new Error('Invalid token');

  const currentSteps = pTokens[tokenIdx];
  let newSteps;

  if (currentSteps === -1) {
    if (roll !== 6) throw new Error('Need a 6 to exit base');
    newSteps = 0;
  } else {
    if (currentSteps + roll > 56) throw new Error('Move overshoots home');
    newSteps = currentSteps + roll;
  }

  pTokens[tokenIdx] = newSteps;
  state.history.push({ username, tokenIdx, from: currentSteps, to: newSteps, roll });

  const pDetail = state.playerDetails.find(p => p.username === username);
  let captured = false;

  // Check capture if landed on main track (0 <= newSteps <= 50)
  if (newSteps >= 0 && newSteps <= 50) {
    const landingGlobal = getGlobalPosition(pDetail.index, newSteps);
    if (!SAFE_GLOBAL_POSITIONS.has(landingGlobal)) {
      // Check other players' tokens
      state.playerDetails.forEach(other => {
        if (other.username === username) return;
        const otherTokens = state.tokens[other.username];
        otherTokens.forEach((oSteps, oIdx) => {
          if (oSteps >= 0 && oSteps <= 50) {
            const oGlobal = getGlobalPosition(other.index, oSteps);
            if (oGlobal === landingGlobal) {
              // Captured! Send back to yard
              otherTokens[oIdx] = -1;
              captured = true;
              state.history.push({
                username,
                action: 'capture',
                target: other.username,
                tokenIdx: oIdx,
                globalPos: landingGlobal
              });
            }
          }
        });
      });
    }
  }

  // Check win condition: all 4 tokens at step 56
  if (pTokens.every(s => s === 56)) {
    state.winner = username;
    state.isOver = true;
    state.waitingForMove = false;
    return state;
  }

  state.waitingForMove = false;
  state.legalTokens = [];

  // Extra turn if rolled 6 OR captured an opponent's token!
  const earnsExtraTurn = (roll === 6 && state.consecutiveSixes < 3) || captured;

  if (earnsExtraTurn) {
    // Stays on same player's turn, wait for next roll
    state.dice = null;
  } else {
    advanceTurn(state);
  }

  return state;
}

function advanceTurn(state) {
  state.dice = null;
  state.consecutiveSixes = 0;
  state.waitingForMove = false;
  state.legalTokens = [];

  state.turnIndex = (state.turnIndex + 1) % state.players.length;
  state.turn = state.players[state.turnIndex];
}

function autoPlay(state) {
  if (state.isOver) return state;
  if (!state.dice) {
    rollDice(state, state.turn);
    return state;
  }
  if (state.waitingForMove && state.legalTokens.length > 0) {
    // Pick first legal token
    return applyMove(state, state.turn, state.legalTokens[0]);
  }
  return state;
}

function getSanitizedState(state) {
  return {
    gameType: 'ludo',
    players: state.players,
    playerDetails: state.playerDetails,
    tokens: state.tokens,
    turn: state.turn,
    turnIndex: state.turnIndex,
    dice: state.dice,
    waitingForMove: state.waitingForMove,
    legalTokens: state.legalTokens,
    winner: state.winner,
    isOver: state.isOver,
    history: state.history.slice(-10)
  };
}

module.exports = {
  createGame,
  getLegalTokens,
  rollDice,
  applyMove,
  autoPlay,
  getSanitizedState,
  SAFE_GLOBAL_POSITIONS
};
