import { VideoView, type VideoPlayer } from 'expo-video';
import { StyleSheet } from 'react-native';

/** O vídeo da galeria como fundo, no lugar do preview da câmera. */
export function VideoLayer({ player }: { player: VideoPlayer }) {
  return (
    <VideoView
      player={player}
      style={StyleSheet.absoluteFill}
      contentFit="contain"
      nativeControls={false}
    />
  );
}
