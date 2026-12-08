import { launchImageLibraryAsync } from 'expo-image-picker';

export type PickedVideo = {
  uri: string;
  /** 0 quando o seletor não informa a duração. */
  durationSec: number;
};

/** Abre a galeria para escolher um vídeo. `null` se o usuário desistir. */
export async function pickVideo(): Promise<PickedVideo | null> {
  const result = await launchImageLibraryAsync({
    mediaTypes: ['videos'],
    allowsEditing: false,
  });
  if (result.canceled) return null;

  const asset = result.assets[0];
  // `duration` vem em milissegundos.
  return { uri: asset.uri, durationSec: (asset.duration ?? 0) / 1000 };
}
