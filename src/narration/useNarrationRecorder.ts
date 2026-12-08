import {
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  type RecordingStatus,
} from 'expo-audio';
import { File } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import type { VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Recorder, RecorderStatus } from '../camera/useRecorder';
import { useElapsedSeconds } from '../ui/useElapsedSeconds';

/** Folga para o expo-video terminar de reconfigurar a sessão de áudio. */
const SESSION_SETTLE_MS = 250;
/** O gravador precisa parar antes do vídeo — ver o docblock do hook. */
const END_MARGIN_SEC = 0.2;
const PLAY_TIMEOUT_MS = 3000;

/**
 * Grava a voz enquanto o vídeo toca mudo, e entrega um .m4a pela folha de
 * compartilhar. Juntar áudio e vídeo exigiria código nativo, que o Expo Go não
 * roda.
 *
 * **A ordem é obrigatória no iOS.** O expo-video troca a sessão de áudio para
 * `.playback` sempre que o vídeo começa ou para de tocar, mesmo mudo, e isso
 * derruba o microfone. Então: o vídeo começa, a sessão assenta, só aí o
 * gravador é preparado; e ele para sozinho (`forDuration`) um instante antes
 * do vídeo acabar.
 *
 * O preço é que o áudio começa uma fração de segundo depois do vídeo. Esse
 * atraso vai no nome do arquivo, para posicionar a faixa no editor.
 */
export function useNarrationRecorder(
  player: VideoPlayer,
  onStopped?: () => void
): Recorder {
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const elapsedSec = useElapsedSeconds(status === 'recording');

  /** Identifica a tomada em curso; mudar o número cancela a preparação. */
  const takeRef = useRef(0);
  const capturingRef = useRef(false);
  const offsetRef = useRef(0);
  const finishRef = useRef<(status: RecordingStatus) => void>(() => {});

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY, (event) =>
    finishRef.current(event)
  );

  const fail = useCallback(
    (cause: unknown) => {
      capturingRef.current = false;
      onStopped?.();
      if (!mountedRef.current) return;
      setError(
        cause instanceof Error ? cause.message : 'Falha ao gravar a narração.'
      );
      setStatus('idle');
    },
    [onStopped]
  );

  // Caminho único de encerramento: vale para o toque no botão e para o fim
  // automático do `forDuration`.
  finishRef.current = async (event) => {
    if (!event.isFinished || !capturingRef.current) return;
    capturingRef.current = false;

    try {
      player.pause();
      onStopped?.();
      if (event.hasError || !recorder.uri) {
        throw new Error(event.error ?? 'Falha ao gravar a narração.');
      }

      if (mountedRef.current) setStatus('saving');
      await setAudioModeAsync({ allowsRecording: false });

      const file = new File(recorder.uri);
      file.rename(`narracao-inicio-${offsetRef.current.toFixed(1)}s.m4a`);
      await shareAsync(file.uri, { UTI: 'public.mpeg-4-audio' });

      try {
        file.delete();
      } catch {
        // best-effort: é só cache
      }
      if (mountedRef.current) setStatus('idle');
    } catch (cause) {
      fail(cause);
    }
  };

  const start = useCallback(() => {
    const take = ++takeRef.current;
    const cancelled = () => take !== takeRef.current || !mountedRef.current;

    setError(null);
    setStatus('recording');

    const run = async () => {
      player.currentTime = 0;
      await playAndWait(player);
      await delay(SESSION_SETTLE_MS);
      if (cancelled()) return;

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      if (cancelled()) return;

      offsetRef.current = player.currentTime;
      const remaining = player.duration - offsetRef.current - END_MARGIN_SEC;
      if (!(remaining > 0)) {
        throw new Error('O vídeo é curto demais para narrar.');
      }

      capturingRef.current = true;
      recorder.record({ forDuration: remaining });
    };

    run().catch((cause: unknown) => {
      if (cancelled()) return;
      player.pause();
      fail(cause);
    });
  }, [player, recorder, fail]);

  const stop = useCallback(() => {
    if (capturingRef.current) {
      // O gravador para antes do vídeo; o resto acontece em `finishRef`.
      recorder.stop().catch(fail);
      return;
    }

    // Toque antes de o microfone abrir: cancela a tomada.
    takeRef.current += 1;
    player.pause();
    onStopped?.();
    setStatus('idle');
  }, [player, recorder, fail, onStopped]);

  const clearError = useCallback(() => setError(null), []);

  return useMemo(
    () => ({ status, elapsedSec, error, start, stop, clearError }),
    [status, elapsedSec, error, start, stop, clearError]
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function playAndWait(player: VideoPlayer): Promise<void> {
  return new Promise((resolve, reject) => {
    const subscription = player.addListener('playingChange', ({ isPlaying }) => {
      if (!isPlaying) return;
      clearTimeout(timeout);
      subscription.remove();
      resolve();
    });
    const timeout = setTimeout(() => {
      subscription.remove();
      reject(new Error('O vídeo não começou a tocar.'));
    }, PLAY_TIMEOUT_MS);

    player.play();
  });
}
