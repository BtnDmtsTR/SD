BEGIN;

CREATE SCHEMA IF NOT EXISTS number_duel;
REVOKE ALL ON SCHEMA number_duel FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS number_duel.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode integer NOT NULL CHECK (mode IN (4, 6, 8, 10)),
  visibility text NOT NULL CHECK (visibility IN ('public', 'private')),
  invite text,
  seconds_per_turn integer NOT NULL CHECK (seconds_per_turn IN (0, 30, 60)),
  turn_deadline timestamptz,
  host_token uuid NOT NULL UNIQUE,
  host_name text NOT NULL,
  guest_token uuid UNIQUE,
  guest_name text,
  host_secret text,
  guest_secret text,
  host_guesses jsonb NOT NULL DEFAULT '[]',
  guest_guesses jsonb NOT NULL DEFAULT '[]',
  phase text NOT NULL DEFAULT 'waiting' CHECK (phase IN ('waiting', 'choosing', 'playing', 'finished', 'closed')),
  first_player text NOT NULL DEFAULT 'host',
  turn text,
  winner text,
  outcome text,
  activity timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE number_duel.rooms
  ADD COLUMN IF NOT EXISTS round_number integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS host_rematch boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS guest_rematch boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS departed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS host_wins integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS guest_wins integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS draws integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS host_seen timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS guest_seen timestamptz,
  ADD COLUMN IF NOT EXISTS bot_at timestamptz,
  ADD COLUMN IF NOT EXISTS guest_is_bot boolean NOT NULL DEFAULT false;

UPDATE number_duel.rooms SET bot_at = clock_timestamp() + interval '30 seconds'
WHERE visibility = 'public' AND phase = 'waiting' AND bot_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS number_duel_invites ON number_duel.rooms (invite) WHERE invite IS NOT NULL;
CREATE INDEX IF NOT EXISTS number_duel_matchmaking ON number_duel.rooms (mode, seconds_per_turn, phase, activity) WHERE visibility = 'public';
ALTER TABLE number_duel.rooms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON number_duel.rooms FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS number_duel.messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES number_duel.rooms(id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('host', 'guest')),
  body text,
  sticker integer CHECK (sticker BETWEEN 1 AND 100),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((body IS NOT NULL AND sticker IS NULL) OR (body IS NULL AND sticker IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS number_duel_chat ON number_duel.messages (room_id, id DESC);
ALTER TABLE number_duel.messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON number_duel.messages FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION number_duel.score(guess text, secret text, show_positions boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $fn$
  WITH positions AS (
    SELECT i, substr(guess, i, 1) AS g, substr(secret, i, 1) AS s
    FROM generate_series(1, length(secret)) AS t(i)
  ), matches AS (
    SELECT count(*) FILTER (WHERE g = s) AS exact,
           coalesce(jsonb_agg(i ORDER BY i) FILTER (WHERE g = s), '[]'::jsonb) AS slots
    FROM positions
  ), frequencies AS (
    SELECT d, (SELECT count(*) FROM positions WHERE g = d) AS guessed,
              (SELECT count(*) FROM positions WHERE s = d) AS actual
    FROM unnest(string_to_array('0 1 2 3 4 5 6 7 8 9', ' ')) AS t(d)
  )
  SELECT jsonb_build_object('guess', guess, 'exact', exact,
    'misplaced', (SELECT sum(least(guessed, actual)) FROM frequencies) - exact,
    'positions', CASE WHEN show_positions THEN slots ELSE '[]'::jsonb END)
  FROM matches;
$fn$;

CREATE OR REPLACE FUNCTION number_duel.bot_number(digits integer)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  candidate text;
BEGIN
  LOOP
    SELECT (1 + floor(random() * 9))::integer::text ||
      string_agg(floor(random() * 10)::integer::text, '' ORDER BY i)
    INTO candidate FROM generate_series(2, digits) AS t(i);
    IF digits = 4 OR (candidate <> repeat(left(candidate, 1), digits)
      AND strpos('01234567890123456789', candidate) = 0
      AND strpos('98765432109876543210', candidate) = 0) THEN
      RETURN candidate;
    END IF;
  END LOOP;
END;
$fn$;

-- Choose from past feedback only. The caller scores the chosen guess afterward.
CREATE OR REPLACE FUNCTION number_duel.bot_guess(digits integer, history jsonb)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  clue jsonb;
  checked jsonb;
  locked text[] := array_fill(NULL::text, ARRAY[digits]);
  slot integer;
  sample_index integer;
  digit_position integer;
  base text;
  candidate text;
  closest text;
  gap integer;
  smallest_gap integer := 2147483647;
BEGIN
  IF jsonb_array_length(history) = 0 THEN RETURN number_duel.bot_number(digits); END IF;

  FOR clue IN SELECT g FROM jsonb_array_elements(history) AS t(g) WHERE g ? 'guess' LOOP
    FOR slot IN SELECT value::integer FROM jsonb_array_elements_text(clue->'positions') LOOP
      locked[slot] := substr(clue->>'guess', slot, 1);
    END LOOP;
  END LOOP;

  SELECT g->>'guess' INTO base FROM jsonb_array_elements(history) AS t(g)
  WHERE g ? 'guess' ORDER BY (g->>'exact')::integer DESC, (g->>'misplaced')::integer DESC LIMIT 1;

  FOR sample_index IN 1..36 LOOP
    candidate := '';
    FOR digit_position IN 1..digits LOOP
      candidate := candidate || coalesce(locked[digit_position],
        CASE WHEN base IS NOT NULL AND sample_index <= 24 AND random() < .62 THEN substr(base, digit_position, 1)
          WHEN digit_position = 1 THEN (1 + floor(random() * 9))::integer::text
          ELSE floor(random() * 10)::integer::text END);
    END LOOP;
    IF history @> jsonb_build_array(jsonb_build_object('guess', candidate)) THEN CONTINUE; END IF;
    gap := 0;
    FOR clue IN SELECT g FROM jsonb_array_elements(history) WITH ORDINALITY AS t(g, ordering)
                WHERE g ? 'guess' ORDER BY ordering DESC LIMIT 8 LOOP
      checked := number_duel.score(clue->>'guess', candidate, false);
      gap := gap + 2 * abs((checked->>'exact')::integer - (clue->>'exact')::integer)
        + abs((checked->>'misplaced')::integer - (clue->>'misplaced')::integer);
      EXIT WHEN gap >= smallest_gap;
    END LOOP;
    IF gap = 0 THEN RETURN candidate; END IF;
    IF gap < smallest_gap THEN
      smallest_gap := gap;
      closest := candidate;
    END IF;
  END LOOP;

  IF closest IS NOT NULL THEN RETURN closest; END IF;
  LOOP
    candidate := number_duel.bot_number(digits);
    IF NOT (history @> jsonb_build_array(jsonb_build_object('guess', candidate))) THEN RETURN candidate; END IF;
  END LOOP;
END;
$fn$;

CREATE OR REPLACE FUNCTION number_duel.best(guesses jsonb)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT coalesce(max((g->>'exact')::integer * 11 + (g->>'misplaced')::integer), 0)
  FROM jsonb_array_elements(guesses) AS t(g);
$fn$;

CREATE OR REPLACE FUNCTION number_duel.finish_turn(room number_duel.rooms, side text, attempt jsonb)
RETURNS number_duel.rooms LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  other_side text := CASE WHEN side = 'host' THEN 'guest' ELSE 'host' END;
  own_guesses jsonb;
  guesses_host jsonb;
  guesses_guest jsonb;
  next_phase text;
  result_winner text;
  result_outcome text;
  host_best integer;
  guest_best integer;
BEGIN
  own_guesses := CASE WHEN side = 'host' THEN room.host_guesses ELSE room.guest_guesses END;
  IF jsonb_array_length(own_guesses) >= (room.mode + 6) THEN RAISE EXCEPTION 'Tahmin hakkın kalmadı.'; END IF;
  own_guesses := own_guesses || jsonb_build_array(attempt);
  guesses_host := CASE WHEN side = 'host' THEN own_guesses ELSE room.host_guesses END;
  guesses_guest := CASE WHEN side = 'guest' THEN own_guesses ELSE room.guest_guesses END;
  next_phase := 'playing';
  IF side <> room.first_player THEN
    host_best := number_duel.best(guesses_host);
    guest_best := number_duel.best(guesses_guest);
    IF greatest(host_best, guest_best) = room.mode * 11 THEN
      result_outcome := 'solved';
    ELSIF jsonb_array_length(own_guesses) >= (room.mode + 6) THEN
      result_outcome := 'limit';
    END IF;
    IF result_outcome IS NOT NULL THEN
      next_phase := 'finished';
      result_winner := CASE WHEN host_best > guest_best THEN 'host' WHEN guest_best > host_best THEN 'guest' ELSE 'draw' END;
    END IF;
  END IF;
  UPDATE number_duel.rooms SET host_guesses = guesses_host, guest_guesses = guesses_guest,
    phase = next_phase, turn = CASE WHEN next_phase = 'playing' THEN other_side END,
    winner = result_winner, outcome = result_outcome, activity = now(),
    host_wins = host_wins + CASE WHEN result_winner = 'host' THEN 1 ELSE 0 END,
    guest_wins = guest_wins + CASE WHEN result_winner = 'guest' THEN 1 ELSE 0 END,
    draws = draws + CASE WHEN result_winner = 'draw' THEN 1 ELSE 0 END,
    turn_deadline = CASE WHEN next_phase = 'playing' AND room.seconds_per_turn > 0
      THEN clock_timestamp() + make_interval(secs => room.seconds_per_turn) END
  WHERE id = room.id RETURNING * INTO room;
  RETURN room;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.sd_duel_v2(
  action text,
  player uuid DEFAULT NULL,
  room_id uuid DEFAULT NULL,
  selection integer DEFAULT NULL,
  turn_seconds integer DEFAULT NULL,
  nickname text DEFAULT NULL,
  value text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  room number_duel.rooms%ROWTYPE;
  heartbeat number_duel.rooms%ROWTYPE;
  side text;
  other_side text;
  candidate text;
  own_guesses jsonb;
  other_guesses jsonb;
  attempt jsonb;
  limit_guesses integer;
BEGIN
  IF action = 'stats' THEN
    RETURN jsonb_build_object(
      'open', count(*) FILTER (WHERE phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'),
      'active', count(*) FILTER (WHERE phase IN ('choosing', 'playing')
        AND host_seen > now() - interval '45 seconds' AND guest_seen > now() - interval '45 seconds'),
      'by_settings', coalesce((
        SELECT jsonb_object_agg(mode::text || ':' || seconds_per_turn::text, total)
        FROM (
          SELECT mode, seconds_per_turn, count(*) AS total FROM number_duel.rooms
          WHERE visibility = 'public' AND phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'
          GROUP BY mode, seconds_per_turn
        ) AS waiting_modes
      ), '{}'::jsonb),
      'by_mode', jsonb_build_object(
        '4', count(*) FILTER (WHERE mode = 4 AND phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'),
        '6', count(*) FILTER (WHERE mode = 6 AND phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'),
        '8', count(*) FILTER (WHERE mode = 8 AND phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'),
        '10', count(*) FILTER (WHERE mode = 10 AND phase = 'waiting' AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes')))
    FROM number_duel.rooms WHERE visibility = 'public' AND phase IN ('waiting', 'choosing', 'playing');
  END IF;

  IF player IS NULL THEN RAISE EXCEPTION 'Oyuncu oturumu bulunamadı.'; END IF;

  IF action IN ('match', 'private', 'join') THEN
    nickname := btrim(nickname);
    IF nickname IS NULL OR length(nickname) NOT BETWEEN 2 AND 18 THEN
      RAISE EXCEPTION 'Oyuncu adı 2–18 karakter olmalı.';
    END IF;
    IF action IN ('match', 'private') AND (selection IS NULL OR selection NOT IN (4, 6, 8, 10)) THEN
      RAISE EXCEPTION 'Geçerli bir hane sayısı seç.';
    END IF;

    IF action IN ('match', 'private') AND (turn_seconds IS NULL OR turn_seconds NOT IN (0, 30, 60)) THEN
      RAISE EXCEPTION 'Geçerli bir tahmin süresi seç.';
    END IF;

    -- Serialize retries with the same player identity and matches in the same mode.
    PERFORM pg_advisory_xact_lock(830501, hashtext(player::text));
    SELECT * INTO room FROM number_duel.rooms WHERE host_token = player OR guest_token = player;
    IF NOT FOUND THEN
      IF action = 'match' THEN
        PERFORM pg_advisory_xact_lock(830502, selection * 100 + turn_seconds);
        SELECT * INTO room FROM number_duel.rooms
         WHERE visibility = 'public' AND mode = selection AND seconds_per_turn = turn_seconds AND phase = 'waiting'
           AND bot_at > clock_timestamp() AND activity > now() - interval '3 minutes'
         ORDER BY bot_at, id LIMIT 1 FOR UPDATE;
      ELSIF action = 'join' THEN
        value := upper(btrim(value));
        IF value IS NULL OR value !~ '^[0-9A-F]{12}$' THEN RAISE EXCEPTION '12 karakterli oda kodunu gir.'; END IF;
        SELECT * INTO room FROM number_duel.rooms
         WHERE invite = value AND phase = 'waiting' AND activity > now() - interval '3 minutes'
         FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Özel oda bulunamadı. Kodu kontrol et veya yeni kod iste.'; END IF;
      END IF;

      IF room.id IS NULL THEN
        IF action = 'private' THEN
          UPDATE number_duel.rooms SET phase = 'closed', invite = NULL
           WHERE invite IS NOT NULL AND phase = 'waiting' AND activity <= now() - interval '3 minutes';
        END IF;
        FOR i IN 1..16 LOOP
          candidate := CASE WHEN action = 'private' THEN
            upper(left(replace(gen_random_uuid()::text, '-', ''), 12))
          END;
          INSERT INTO number_duel.rooms (mode, visibility, invite, host_token, host_name, seconds_per_turn, bot_at)
          VALUES (selection, CASE WHEN action = 'private' THEN 'private' ELSE 'public' END, candidate, player, nickname, turn_seconds,
            CASE WHEN action = 'match' THEN clock_timestamp() + interval '30 seconds' END)
          ON CONFLICT DO NOTHING RETURNING * INTO room;
          EXIT WHEN room.id IS NOT NULL;
        END LOOP;
        IF room.id IS NULL THEN RAISE EXCEPTION 'Oda oluşturulamadı. Yeniden dene.'; END IF;
      ELSE
        UPDATE number_duel.rooms SET guest_token = player, guest_name = nickname, guest_seen = now(),
          phase = 'choosing', invite = NULL, bot_at = NULL, activity = now(),
          first_player = CASE WHEN random() < .5 THEN 'host' ELSE 'guest' END
        WHERE id = room.id RETURNING * INTO room;
      END IF;
    END IF;
  ELSE
    IF action = 'state' THEN
      SELECT * INTO room FROM number_duel.rooms WHERE id = room_id AND player IN (host_token, guest_token);
    ELSE
      SELECT * INTO room FROM number_duel.rooms WHERE id = room_id AND player IN (host_token, guest_token) FOR UPDATE;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'Oda veya oyuncu oturumu bulunamadı.'; END IF;
  END IF;

  side := CASE WHEN room.host_token = player THEN 'host' ELSE 'guest' END;
  other_side := CASE WHEN side = 'host' THEN 'guest' ELSE 'host' END;
  limit_guesses := room.mode + 6;

  CASE action
    WHEN 'state' THEN
      IF room.phase IN ('waiting', 'choosing', 'playing') AND
        coalesce(CASE WHEN side = 'host' THEN room.host_seen ELSE room.guest_seen END, '-infinity'::timestamptz)
          <= clock_timestamp() - interval '12 seconds' THEN
        UPDATE number_duel.rooms SET
          host_seen = CASE WHEN side = 'host' THEN clock_timestamp() ELSE host_seen END,
          guest_seen = CASE WHEN side = 'guest' THEN clock_timestamp() ELSE guest_seen END
        WHERE id = room.id AND phase IN ('waiting', 'choosing', 'playing')
        RETURNING * INTO heartbeat;
        IF FOUND THEN room := heartbeat; END IF;
      END IF;
      IF room.phase = 'waiting' AND room.visibility = 'public' AND room.bot_at <= clock_timestamp()
        AND room.activity > now() - interval '3 minutes' THEN
        SELECT * INTO room FROM number_duel.rooms WHERE id = room.id FOR UPDATE;
        IF room.phase = 'waiting' AND room.bot_at <= clock_timestamp() THEN
          UPDATE number_duel.rooms SET guest_is_bot = true, guest_name = 'Düello Botu',
            guest_secret = number_duel.bot_number(room.mode), phase = 'choosing',
            first_player = CASE WHEN random() < .5 THEN 'host' ELSE 'guest' END,
            bot_at = NULL, activity = now() WHERE id = room.id RETURNING * INTO room;
        END IF;
      ELSIF room.phase = 'playing' AND room.guest_is_bot AND room.turn = 'guest'
        AND room.activity + interval '2 seconds' <= clock_timestamp() THEN
        SELECT * INTO room FROM number_duel.rooms WHERE id = room.id FOR UPDATE;
        IF room.phase = 'playing' AND room.turn = 'guest'
          AND room.activity + interval '2 seconds' <= clock_timestamp() THEN
          candidate := number_duel.bot_guess(room.mode, room.guest_guesses);
          room := number_duel.finish_turn(room, 'guest', number_duel.score(candidate, room.host_secret, room.mode = 4));
        END IF;
      ELSIF room.phase = 'playing' AND room.turn_deadline <= clock_timestamp()
        AND NOT (room.guest_is_bot AND room.turn = 'guest') THEN
        SELECT * INTO room FROM number_duel.rooms WHERE id = room.id FOR UPDATE;
        IF room.phase = 'playing' AND room.turn_deadline <= clock_timestamp()
          AND NOT (room.guest_is_bot AND room.turn = 'guest') THEN
          room := number_duel.finish_turn(room, room.turn, '{"passed":true}'::jsonb);
        END IF;
      ELSIF room.phase = 'waiting' AND room.activity <= now() - interval '3 minutes' THEN
        room.phase := 'closed';
        room.invite := NULL;
      ELSIF room.phase = 'waiting' AND room.activity <= now() - interval '20 seconds' THEN
        UPDATE number_duel.rooms SET activity = now() WHERE id = room.id AND phase = 'waiting' RETURNING * INTO room;
        IF NOT FOUND THEN SELECT * INTO room FROM number_duel.rooms WHERE id = room_id; END IF;
      END IF;
    WHEN 'secret' THEN
      IF room.phase <> 'choosing' THEN RAISE EXCEPTION 'Gizli sayı seçme aşaması sona erdi.'; END IF;
      IF (side = 'host' AND room.host_secret IS NOT NULL) OR (side = 'guest' AND room.guest_secret IS NOT NULL) THEN
        RAISE EXCEPTION 'Gizli sayın zaten kilitlendi.';
      END IF;
      IF value IS NULL OR length(value) <> room.mode OR value !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'İlk rakamı sıfır olmayan % haneli sayı gir.', room.mode;
      END IF;
      IF room.mode > 4 AND (value = repeat(left(value, 1), room.mode)
        OR strpos('01234567890123456789', value) > 0 OR strpos('98765432109876543210', value) > 0) THEN
        RAISE EXCEPTION 'Ardışık bir dizi veya tamamen aynı rakamlardan oluşan bir sayı seçemezsin.';
      END IF;
      IF side = 'host' THEN room.host_secret := value; ELSE room.guest_secret := value; END IF;
      IF room.host_secret IS NOT NULL AND room.guest_secret IS NOT NULL THEN
        room.phase := 'playing';
        room.turn := room.first_player;
        IF room.seconds_per_turn > 0 THEN
          room.turn_deadline := clock_timestamp() + make_interval(secs => room.seconds_per_turn);
        END IF;
      END IF;
      UPDATE number_duel.rooms SET host_secret = room.host_secret, guest_secret = room.guest_secret,
        phase = room.phase, turn = room.turn, turn_deadline = room.turn_deadline, activity = now() WHERE id = room.id;
    WHEN 'guess' THEN
      IF room.phase <> 'playing' OR room.turn IS DISTINCT FROM side THEN RAISE EXCEPTION 'Şu anda sıra sende değil.'; END IF;
      IF value IS NULL OR length(value) <> room.mode OR value !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'İlk rakamı sıfır olmayan % haneli sayı gir.', room.mode;
      END IF;
      own_guesses := CASE WHEN side = 'host' THEN room.host_guesses ELSE room.guest_guesses END;
      IF own_guesses @> jsonb_build_array(jsonb_build_object('guess', value)) THEN RAISE EXCEPTION 'Bu sayıyı daha önce denedin.'; END IF;
      IF room.turn_deadline <= clock_timestamp() THEN
        room := number_duel.finish_turn(room, side, '{"passed":true}'::jsonb);
      ELSE
        attempt := number_duel.score(value, CASE WHEN side = 'host' THEN room.guest_secret ELSE room.host_secret END, room.mode = 4);
        room := number_duel.finish_turn(room, side, attempt);
      END IF;
    WHEN 'chat', 'sticker' THEN
      IF room.guest_token IS NULL OR room.phase NOT IN ('choosing', 'playing', 'finished') THEN
        RAISE EXCEPTION 'Sohbet, iki oyuncu odaya katılınca açılır.';
      END IF;
      value := btrim(value);
      IF value IS NULL OR length(value) NOT BETWEEN 1 AND 280 THEN
        RAISE EXCEPTION 'Mesaj 1–280 karakter olmalı.';
      END IF;
      IF (SELECT count(*) FROM number_duel.messages
          WHERE number_duel.messages.room_id = room.id AND sender = side
            AND sent_at > clock_timestamp() - interval '3 seconds') >= 3 THEN
        RAISE EXCEPTION 'Yeni mesaj göndermek için birkaç saniye bekle.';
      END IF;
      IF action = 'sticker' THEN
        IF value !~ '^([1-9][0-9]?|100)$' THEN RAISE EXCEPTION 'Geçerli bir ifade seç.'; END IF;
        INSERT INTO number_duel.messages (room_id, sender, sticker) VALUES (room.id, side, value::integer);
      ELSE
        INSERT INTO number_duel.messages (room_id, sender, body) VALUES (room.id, side, value);
      END IF;
      DELETE FROM number_duel.messages AS old WHERE old.room_id = room.id AND old.id < (
        SELECT m.id FROM number_duel.messages AS m WHERE m.room_id = room.id ORDER BY m.id DESC OFFSET 49 LIMIT 1
      );
    WHEN 'rematch' THEN
      IF room.phase <> 'finished' OR room.departed OR room.outcome = 'left' THEN
        RAISE EXCEPTION 'Bu odada rövanş başlatılamıyor.';
      END IF;
      room.host_rematch := room.host_rematch OR side = 'host';
      room.guest_rematch := room.guest_rematch OR side = 'guest' OR room.guest_is_bot;
      IF room.host_rematch AND room.guest_rematch THEN
        UPDATE number_duel.rooms SET round_number = round_number + 1, phase = 'choosing',
          host_rematch = false, guest_rematch = false, host_secret = NULL,
          guest_secret = CASE WHEN room.guest_is_bot THEN number_duel.bot_number(room.mode) END,
          host_guesses = '[]', guest_guesses = '[]', winner = NULL, outcome = NULL, activity = now(),
          first_player = CASE WHEN first_player = 'host' THEN 'guest' ELSE 'host' END
        WHERE id = room.id RETURNING * INTO room;
      ELSE
        UPDATE number_duel.rooms SET host_rematch = room.host_rematch, guest_rematch = room.guest_rematch
        WHERE id = room.id RETURNING * INTO room;
      END IF;
    WHEN 'leave' THEN
      IF room.phase = 'finished' THEN
        UPDATE number_duel.rooms SET departed = true WHERE id = room.id RETURNING * INTO room;
      ELSIF room.phase <> 'closed' THEN
        UPDATE number_duel.rooms SET phase = CASE WHEN phase = 'playing' THEN 'finished' ELSE 'closed' END,
          winner = CASE WHEN phase = 'playing' THEN other_side END,
          host_wins = host_wins + CASE WHEN phase = 'playing' AND other_side = 'host' THEN 1 ELSE 0 END,
          guest_wins = guest_wins + CASE WHEN phase = 'playing' AND other_side = 'guest' THEN 1 ELSE 0 END,
          outcome = 'left', invite = NULL, turn = NULL, turn_deadline = NULL, activity = now()
        WHERE id = room.id RETURNING * INTO room;
      END IF;
    WHEN 'match', 'private', 'join' THEN NULL;
    ELSE RAISE EXCEPTION 'Bu işlem tanınmadı.';
  END CASE;

  own_guesses := CASE WHEN side = 'host' THEN room.host_guesses ELSE room.guest_guesses END;
  other_guesses := CASE WHEN side = 'host' THEN room.guest_guesses ELSE room.host_guesses END;
  RETURN jsonb_build_object(
    'id', room.id, 'mode', room.mode, 'limit', limit_guesses, 'visibility', room.visibility,
    'invite', CASE WHEN side = 'host' THEN room.invite END,
    'seconds', room.seconds_per_turn, 'bot', room.guest_is_bot,
    'match_remaining_ms', CASE WHEN room.phase = 'waiting' AND room.bot_at IS NOT NULL
      THEN greatest(0, floor(extract(epoch FROM room.bot_at - clock_timestamp()) * 1000)) END,
    'remaining_ms',
      CASE WHEN room.turn_deadline IS NOT NULL THEN greatest(0, floor(extract(epoch FROM room.turn_deadline - clock_timestamp()) * 1000)) END,
    'phase', room.phase, 'role', side, 'turn', room.turn, 'first_player', room.first_player,
    'host_name', room.host_name, 'guest_name', room.guest_name,
    'host_ready', room.host_secret IS NOT NULL, 'guest_ready', room.guest_secret IS NOT NULL,
    'my_secret', CASE WHEN side = 'host' THEN room.host_secret ELSE room.guest_secret END,
    'guesses', own_guesses, 'opponent_count', jsonb_array_length(other_guesses),
    'winner', room.winner, 'outcome', room.outcome, 'round', room.round_number,
    'score', jsonb_build_object('host', room.host_wins, 'guest', room.guest_wins, 'draws', room.draws),
    'rival_online', room.guest_is_bot OR coalesce(CASE WHEN side = 'host' THEN room.guest_seen ELSE room.host_seen END
      > clock_timestamp() - interval '45 seconds', false),
    'rematch', CASE WHEN side = 'host' THEN room.host_rematch ELSE room.guest_rematch END,
    'rival_rematch', CASE WHEN side = 'host' THEN room.guest_rematch ELSE room.host_rematch END,
    'can_rematch', room.phase = 'finished' AND NOT room.departed AND room.outcome <> 'left',
    'rival_secret', CASE WHEN room.phase = 'finished' AND room.outcome IN ('solved', 'limit')
      THEN CASE WHEN side = 'host' THEN room.guest_secret ELSE room.host_secret END END,
    'messages', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'sticker', m.sticker) ORDER BY m.id)
      FROM number_duel.messages AS m WHERE m.room_id = room.id
    ), '[]'::jsonb));
END;
$fn$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA number_duel FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sd_duel_v2(text, uuid, uuid, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sd_duel_v2(text, uuid, uuid, integer, integer, text, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
