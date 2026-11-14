CREATE TABLE IF NOT EXISTS messages (
  id VARCHAR(50) PRIMARY KEY,
  room VARCHAR(50) NOT NULL,
  username VARCHAR(50) NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  body VARCHAR(500) NOT NULL,
  created BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages (room, created);

CREATE TABLE IF NOT EXISTS game_stats (
  username VARCHAR(50) NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  game VARCHAR(20) NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  played INTEGER NOT NULL DEFAULT 0,
  updated BIGINT NOT NULL,
  PRIMARY KEY (username, game)
);
