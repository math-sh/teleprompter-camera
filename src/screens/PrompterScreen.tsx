import type { CameraType, CameraView } from 'expo-camera';
import { useKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { useVideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CameraLayer } from '../camera/CameraLayer';
import { useRecorder } from '../camera/useRecorder';
import { pickVideo, type PickedVideo } from '../narration/pickVideo';
import { useNarrationRecorder } from '../narration/useNarrationRecorder';
import { VideoLayer } from '../narration/VideoLayer';
import { DEFAULT_SCRIPT } from '../prompter/defaultScript';
import { countWords, durationToPxPerSec, impliedWpm } from '../prompter/speed';
import { TeleprompterOverlay } from '../prompter/TeleprompterOverlay';
import { useScrollEngine } from '../prompter/useScrollEngine';
import { layout, speed as speedRange, typography } from '../theme';
import { Controls } from '../ui/Controls';
import { Countdown } from '../ui/Countdown';
import { ScriptEditorModal } from './ScriptEditorModal';

const COUNTDOWN_FROM = 3;
const COUNTDOWN_TICK_MS = 900;

/** ~1 minuto é o tempo do roteiro padrão num ritmo de conversa (≈140 ppm). */
const DEFAULT_DURATION_SEC = 60;

export function PrompterScreen() {
  // Sem isto a tela apaga no meio de uma tomada. Vale para a tela inteira e
  // não só durante a gravação: você também fica parado lendo enquanto se
  // enquadra, sem tocar em nada.
  useKeepAwake();

  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const cameraRef = useRef<CameraView | null>(null);

  const [script, setScript] = useState(DEFAULT_SCRIPT);
  // Frontal é o padrão: ler o roteiro olhando para a lente é o caso principal.
  // A traseira serve para narrar em off enquanto se filma outra coisa.
  const [facing, setFacing] = useState<CameraType>('front');
  const [fontSize, setFontSize] = useState(36);
  const [durationSec, setDurationSec] = useState(DEFAULT_DURATION_SEC);
  const [contentHeight, setContentHeight] = useState(0);
  const [isScrolling, setIsScrolling] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [editorVisible, setEditorVisible] = useState(false);

  /** `null` = filmando com a câmera; senão, narrando sobre este vídeo. */
  const [video, setVideo] = useState<PickedVideo | null>(null);
  // Mudo porque o som do alto-falante vazaria no microfone.
  const player = useVideoPlayer(video?.uri ?? null, (created) => {
    created.muted = true;
  });

  const handleScrollComplete = useCallback(() => setIsScrolling(false), []);
  const engine = useScrollEngine(handleScrollComplete);

  const stopScrolling = useCallback(() => {
    engine.pause();
    setIsScrolling(false);
  }, [engine]);

  // Os dois hooks sempre rodam (regra dos hooks); a fonte escolhe qual vale.
  const cameraRecorder = useRecorder(cameraRef, stopScrolling);
  const narrationRecorder = useNarrationRecorder(player, stopScrolling);
  const recorder = video ? narrationRecorder : cameraRecorder;
  // Desestruturado de propósito: estas referências são estáveis, enquanto o
  // objeto `recorder` muda a cada tique do cronômetro. Um efeito que dependa
  // do objeto inteiro reinicia seus timers sem parar durante a gravação.
  const { start: startRecording, stop: stopRecording, clearError } = recorder;

  // --- Geometria da banda de leitura -------------------------------------
  // O topo depende do inset real do aparelho: 44pt no XR (notch) e 59pt no
  // 15 Pro (Dynamic Island). Um valor fixo esconderia o texto atrás do
  // recorte num dos dois.
  const bandTop = insets.top + layout.bandTopGap;
  const bandHeight = Math.round(windowHeight * layout.bandHeightRatio);
  const lineHeight = Math.round(fontSize * typography.lineHeightRatio);

  const words = useMemo(() => countWords(script), [script]);
  const pace = useMemo(
    () => impliedWpm(words, durationSec),
    [words, durationSec]
  );

  // A rolagem termina com a última linha parada na altura de leitura, e não
  // com o texto inteiro fora da tela.
  const maxScroll = Math.max(0, contentHeight - lineHeight);

  useEffect(() => {
    engine.setMaxScroll(maxScroll);
  }, [engine, maxScroll]);

  // Duração → px/s. Reage a fonte e roteiro (via maxScroll) e ao tempo escolhido.
  useEffect(() => {
    engine.pxPerSec.value = durationToPxPerSec(maxScroll, durationSec);
  }, [engine, maxScroll, durationSec]);

  // --- Contagem regressiva ------------------------------------------------
  useEffect(() => {
    if (countdown === null) return;

    if (countdown <= 0) {
      setCountdown(null);
      startRecording();
      engine.start();
      setIsScrolling(true);
      return;
    }

    const id = setTimeout(
      () => setCountdown((current) => (current === null ? null : current - 1)),
      COUNTDOWN_TICK_MS
    );
    return () => clearTimeout(id);
  }, [countdown, engine, startRecording]);

  useEffect(() => {
    if (!recorder.error) return;
    Alert.alert('Não foi possível gravar', recorder.error, [
      { text: 'OK', onPress: clearError },
    ]);
  }, [recorder.error, clearError]);

  // --- Ações --------------------------------------------------------------
  const handleToggleRecording = useCallback(() => {
    if (recorder.status === 'recording') {
      stopRecording();
      return;
    }

    if (countdown !== null) {
      setCountdown(null); // segundo toque durante a contagem = cancelar
      return;
    }

    // Toda tomada nova começa do topo do roteiro.
    engine.reset();
    setIsScrolling(false);
    setCountdown(COUNTDOWN_FROM);
  }, [recorder.status, stopRecording, countdown, engine]);

  const handleToggleScroll = useCallback(() => {
    if (isScrolling) {
      stopScrolling();
    } else {
      engine.start();
      setIsScrolling(true);
    }
  }, [isScrolling, engine, stopScrolling]);

  const handleRewind = useCallback(() => {
    engine.reset();
    setIsScrolling(false);
  }, [engine]);

  const handleToggleFacing = useCallback(() => {
    setFacing((current) => (current === 'front' ? 'back' : 'front'));
  }, []);

  // Trocar de câmera reconfigura a sessão de captura, o que encerra a gravação
  // em andamento (ver o docblock do CameraLayer). Barrar durante a contagem
  // regressiva também não é excesso de zelo: ela dura 2,7s e o `recordAsync`
  // dispara no tique zero, então um toque no último instante deixaria a troca
  // de device em voo bem na hora de começar a gravar.
  const canToggleFacing = countdown === null && recorder.status === 'idle';

  const handlePickVideo = useCallback(async () => {
    try {
      const picked = await pickVideo();
      if (!picked) return;

      engine.reset();
      setIsScrolling(false);
      setVideo(picked);
      // O roteiro leva o mesmo tempo que o vídeo; o stepper continua livre.
      if (picked.durationSec > 0) {
        setDurationSec(
          Math.min(
            Math.max(Math.round(picked.durationSec), speedRange.minSec),
            speedRange.maxSec
          )
        );
      }
    } catch (cause) {
      Alert.alert(
        'Não foi possível abrir o vídeo',
        cause instanceof Error ? cause.message : 'Tente outro arquivo.'
      );
    }
  }, [engine]);

  const handleUseCamera = useCallback(() => {
    engine.reset();
    setIsScrolling(false);
    setVideo(null);
  }, [engine]);

  const handleSaveScript = useCallback((next: string) => {
    setScript(next);
    setEditorVisible(false);
  }, []);

  const handleCameraError = useCallback((message: string) => {
    Alert.alert('Erro na câmera', message);
  }, []);

  const clampFontSize = useCallback((next: number) => {
    setFontSize(
      Math.min(Math.max(next, typography.minFontSize), typography.maxFontSize)
    );
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      {/* A câmera é desmontada no modo vídeo para liberar o microfone. */}
      {video ? (
        <VideoLayer player={player} />
      ) : (
        <CameraLayer
          ref={cameraRef}
          active={!editorVisible}
          facing={facing}
          onReady={() => {}}
          onError={handleCameraError}
        />
      )}

      <TeleprompterOverlay
        script={script}
        fontSize={fontSize}
        engine={engine}
        bandTop={bandTop}
        bandHeight={bandHeight}
        onContentHeightChange={setContentHeight}
      />

      {/* Área de toque sobre a banda: pausar e retomar sem procurar botão.
          O overlay em si é pointerEvents="none" para não capturar nada. */}
      <Pressable
        onPress={handleToggleScroll}
        style={[styles.tapTarget, { top: bandTop, height: bandHeight }]}
      />

      <Countdown value={countdown && countdown > 0 ? countdown : null} />

      <Controls
        bottomInset={insets.bottom}
        fontSize={fontSize}
        onFontSizeChange={clampFontSize}
        durationSec={durationSec}
        onDurationChange={setDurationSec}
        words={words}
        pace={pace}
        isRecording={recorder.status === 'recording'}
        isSaving={recorder.status === 'saving'}
        recordElapsedSec={recorder.elapsedSec}
        onToggleRecording={handleToggleRecording}
        isScrolling={isScrolling}
        onToggleScroll={handleToggleScroll}
        onRewind={handleRewind}
        onToggleFacing={handleToggleFacing}
        canToggleFacing={canToggleFacing}
        videoDurationSec={video ? video.durationSec : null}
        canChangeSource={canToggleFacing}
        onPickVideo={handlePickVideo}
        onUseCamera={handleUseCamera}
        onEditScript={() => setEditorVisible(true)}
      />

      <ScriptEditorModal
        visible={editorVisible}
        script={script}
        durationSec={durationSec}
        onSave={handleSaveScript}
        onCancel={() => setEditorVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  tapTarget: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
});
