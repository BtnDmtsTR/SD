-- Rakibin tahminlerini, oyuncu tokenini doğrulayarak getirir.
-- Mevcut sd_rooms tablosundaki player1_guesses / player2_guesses alanlarını kullanır.

CREATE OR REPLACE FUNCTION public.sd_get_opponent_guesses(
    p_room_code TEXT,
    p_player_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_room public.sd_rooms%ROWTYPE;
    v_guesses JSONB;
BEGIN
    SELECT *
    INTO v_room
    FROM public.sd_rooms
    WHERE room_code = p_room_code;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Oda bulunamadı.';
    END IF;

    IF p_player_token = v_room.player1_token THEN
        v_guesses := COALESCE(v_room.player2_guesses, '[]'::JSONB);
    ELSIF p_player_token = v_room.player2_token THEN
        v_guesses := COALESCE(v_room.player1_guesses, '[]'::JSONB);
    ELSE
        RAISE EXCEPTION 'Bu odada oyuncu değilsin.';
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'guesses', v_guesses
    );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.sd_get_opponent_guesses(TEXT, UUID)
TO anon, authenticated;
