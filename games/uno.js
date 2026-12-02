// Uno Authoritative Server Engine
'use strict';
const crypto = require('crypto');

const COLORS = ['red', 'yellow', 'green', 'blue'];
const VALUES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', 'draw2'];

function generateDeck() {
  const deck = [];
  let cardId = 1;

  for (const color of COLORS) {
    // One '0' per color
    deck.push({ id: `c-${cardId++}`, color, value: '0' });
    // Two each of '1'-'9' and action cards
    for (const val of VALUES.slice(1)) {
      deck.push({ id: `c-${cardId++}`, color, value: val });
      deck.push({ id: `c-${cardId++}`, color, value: val });
    }
  }

  // 4 Wild and 4 Wild Draw Four
  for (let i = 0; i < 4; i++) {
    deck.push({ id: `c-${cardId++}`, color: 'wild', value: 'wild' });
    deck.push({ id: `c-${cardId++}`, color: 'wild', value: 'wild4' });
  }

  return shuffle(deck);
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function createGame(players) {
  if (players.length < 2 || players.length > 6) {
    throw new Error('Uno requires 2 to 6 players');
  }

  const deck = generateDeck();
  const hands = {};
  players.forEach(p => (hands[p] = []));

  // Deal 7 cards to each player
  for (let i = 0; i < 7; i++) {
    for (const p of players) {
      hands[p].push(deck.pop());
    }
  }

  // First card on discard pile (avoid Wild Draw Four as first card)
  let firstCard = deck.pop();
  while (firstCard.value === 'wild4') {
    deck.unshift(firstCard);
    firstCard = deck.pop();
  }

  const discardPile = [firstCard];
  const activeColor = firstCard.color === 'wild' ? COLORS[crypto.randomInt(0, 4)] : firstCard.color;

  const state = {
    gameType: 'uno',
    players: [...players],
    hands, // PRIVATE to server!
    deck,  // PRIVATE to server!
    discardPile,
    topCard: firstCard,
    activeColor,
    turnIndex: 0,
    turn: players[0],
    direction: 1, // 1 = clockwise, -1 = counter-clockwise
    drawnThisTurn: null, // card drawn if any
    unoCalled: { [players[0]]: false },
    unoVulnerable: null, // username vulnerable to "catch"
    winner: null,
    isOver: false,
    history: []
  };

  // If first card was an action card, apply it
  if (firstCard.value === 'skip') {
    state.turnIndex = (state.turnIndex + 1) % players.length;
    state.turn = players[state.turnIndex];
  } else if (firstCard.value === 'reverse') {
    if (players.length === 2) {
      state.turnIndex = (state.turnIndex + 1) % players.length;
      state.turn = players[state.turnIndex];
    } else {
      state.direction = -1;
      state.turnIndex = players.length - 1;
      state.turn = players[state.turnIndex];
    }
  } else if (firstCard.value === 'draw2') {
    drawCards(state, players[0], 2);
    state.turnIndex = (state.turnIndex + 1) % players.length;
    state.turn = players[state.turnIndex];
  }

  return state;
}

function drawCards(state, username, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (state.deck.length === 0) {
      // Reshuffle discard pile leaving top card
      if (state.discardPile.length <= 1) break;
      const top = state.discardPile.pop();
      state.deck = shuffle(state.discardPile);
      state.discardPile = [top];
    }
    if (state.deck.length > 0) {
      const c = state.deck.pop();
      state.hands[username].push(c);
      drawn.push(c);
    }
  }
  return drawn;
}

function canPlayCard(card, topCard, activeColor, playerHand) {
  // Wild cards
  if (card.value === 'wild') return true;
  if (card.value === 'wild4') {
    // Official Uno rule: Wild Draw 4 can only be played if player has NO card of the current active color
    const hasColor = playerHand.some(c => c.id !== card.id && c.color === activeColor);
    return !hasColor;
  }
  // Match active color or card value
  return card.color === activeColor || card.value === topCard.value;
}

function getLegalCardIds(state, username) {
  if (state.isOver || state.turn !== username) return [];
  const hand = state.hands[username] || [];
  return hand
    .filter(c => canPlayCard(c, state.topCard, state.activeColor, hand))
    .map(c => c.id);
}

function applyMove(state, username, move) {
  if (state.isOver) throw new Error('Game is over');

  const action = move.action; // 'play', 'draw', 'pass', 'call_uno', 'catch_uno'

  // Catch Uno can be performed by ANY player when someone is vulnerable
  if (action === 'catch_uno') {
    if (!state.unoVulnerable || state.unoVulnerable === username) {
      throw new Error('No player to catch');
    }
    const victim = state.unoVulnerable;
    state.unoVulnerable = null;
    drawCards(state, victim, 2);
    state.history.push({ action: 'caught', by: username, victim });
    return state;
  }

  if (state.turn !== username) throw new Error('Not your turn');

  // Next player acts: vulnerability clears
  if (state.unoVulnerable && state.unoVulnerable !== username) {
    state.unoVulnerable = null;
  }

  if (action === 'draw') {
    if (state.drawnThisTurn) throw new Error('Already drawn this turn');
    const drawn = drawCards(state, username, 1);
    if (drawn.length === 0) {
      advanceTurn(state);
      return state;
    }
    state.drawnThisTurn = drawn[0];
    state.history.push({ action: 'draw', username });
    return state;
  }

  if (action === 'pass') {
    if (!state.drawnThisTurn) throw new Error('Must draw before passing');
    state.drawnThisTurn = null;
    advanceTurn(state);
    return state;
  }

  if (action === 'play') {
    const cardId = move.cardId;
    const chosenColor = move.chosenColor; // Required for wild / wild4
    const callUno = Boolean(move.callUno);

    const hand = state.hands[username];
    const cardIdx = hand.findIndex(c => c.id === cardId);
    if (cardIdx === -1) throw new Error('Card not in hand');

    const card = hand[cardIdx];
    if (!canPlayCard(card, state.topCard, state.activeColor, hand)) {
      throw new Error('Illegal card play');
    }

    if (card.color === 'wild') {
      if (!COLORS.includes(chosenColor)) {
        throw new Error('Must choose a valid color (red, yellow, green, blue)');
      }
    }

    // Remove from hand and add to discard pile
    hand.splice(cardIdx, 1);
    state.discardPile.push(card);
    state.topCard = card;
    state.activeColor = card.color === 'wild' ? chosenColor : card.color;
    state.drawnThisTurn = null;

    // Check Uno declaration
    if (hand.length === 1) {
      if (callUno) {
        state.unoCalled[username] = true;
        state.unoVulnerable = null;
        state.history.push({ action: 'call_uno', username });
      } else {
        state.unoCalled[username] = false;
        state.unoVulnerable = username; // Can be caught!
      }
    } else {
      state.unoCalled[username] = false;
    }

    state.history.push({
      action: 'play',
      username,
      card: { color: card.color, value: card.value },
      activeColor: state.activeColor
    });

    // Win check: 0 cards left
    if (hand.length === 0) {
      state.winner = username;
      state.isOver = true;
      state.unoVulnerable = null;
      return state;
    }

    // Apply special card effects
    applySpecialCard(state, card);
    return state;
  }

  throw new Error(`Unknown action: ${action}`);
}

function applySpecialCard(state, card) {
  const pCount = state.players.length;

  if (card.value === 'reverse') {
    if (pCount === 2) {
      // With 2 players, reverse acts like a Skip! (Current player gets another turn)
      // We don't advance turn, or advance 2
      // Let's advance turn twice
      advanceTurn(state, 2);
    } else {
      state.direction *= -1;
      advanceTurn(state, 1);
    }
  } else if (card.value === 'skip') {
    advanceTurn(state, 2);
  } else if (card.value === 'draw2') {
    // Next player draws 2 and skips turn
    const nextIdx = getNextIndex(state, 1);
    const victim = state.players[nextIdx];
    drawCards(state, victim, 2);
    advanceTurn(state, 2);
  } else if (card.value === 'wild4') {
    // Next player draws 4 and skips turn
    const nextIdx = getNextIndex(state, 1);
    const victim = state.players[nextIdx];
    drawCards(state, victim, 4);
    advanceTurn(state, 2);
  } else {
    // Normal card
    advanceTurn(state, 1);
  }
}

function getNextIndex(state, steps = 1) {
  const len = state.players.length;
  let idx = (state.turnIndex + state.direction * steps) % len;
  if (idx < 0) idx += len;
  return idx;
}

function advanceTurn(state, steps = 1) {
  state.turnIndex = getNextIndex(state, steps);
  state.turn = state.players[state.turnIndex];
  state.drawnThisTurn = null;
}

function autoPlay(state) {
  if (state.isOver) return state;
  const username = state.turn;
  const legal = getLegalCardIds(state, username);

  if (legal.length > 0) {
    const cardId = legal[0];
    const card = state.hands[username].find(c => c.id === cardId);
    let chosenColor = null;
    if (card.color === 'wild') {
      chosenColor = COLORS[crypto.randomInt(0, COLORS.length)];
    }
    // Always call UNO if playing down to 1 card
    const willHaveOne = state.hands[username].length === 2;
    return applyMove(state, username, {
      action: 'play',
      cardId,
      chosenColor,
      callUno: willHaveOne
    });
  }

  if (!state.drawnThisTurn) {
    applyMove(state, username, { action: 'draw' });
    // If drawn card is legal, play it
    const afterLegal = getLegalCardIds(state, username);
    if (afterLegal.length > 0 && afterLegal.includes(state.drawnThisTurn?.id)) {
      const card = state.drawnThisTurn;
      let chosenColor = null;
      if (card.color === 'wild') {
        chosenColor = COLORS[crypto.randomInt(0, COLORS.length)];
      }
      return applyMove(state, username, {
        action: 'play',
        cardId: card.id,
        chosenColor,
        callUno: state.hands[username].length === 2
      });
    }
    // Otherwise pass
    return applyMove(state, username, { action: 'pass' });
  }

  return applyMove(state, username, { action: 'pass' });
}

/**
 * CRITICAL SECURITY FUNCTION:
 * Returns the state sanitized for a specific recipient.
 * The recipient ONLY receives their own hand!
 * All other hands are replaced by card counts.
 * The deck and discard pile (except topCard) are completely omitted.
 */
function getSanitizedState(state, forUsername) {
  const handCounts = {};
  state.players.forEach(p => {
    handCounts[p] = state.hands[p] ? state.hands[p].length : 0;
  });

  const myHand = forUsername && state.hands[forUsername] ? state.hands[forUsername] : [];
  const legalCardIds = forUsername && state.turn === forUsername ? getLegalCardIds(state, forUsername) : [];

  return {
    gameType: 'uno',
    players: state.players,
    handCounts,
    myHand,
    legalCardIds,
    topCard: state.topCard,
    activeColor: state.activeColor,
    turn: state.turn,
    direction: state.direction,
    drawnThisTurn: state.turn === forUsername && state.drawnThisTurn ? state.drawnThisTurn : null,
    unoVulnerable: state.unoVulnerable,
    winner: state.winner,
    isOver: state.isOver,
    history: state.history.slice(-8)
  };
}

module.exports = {
  createGame,
  canPlayCard,
  getLegalCardIds,
  applyMove,
  autoPlay,
  getSanitizedState,
  generateDeck
};
