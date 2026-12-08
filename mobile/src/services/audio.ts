// iOS audio session for spoken guidance. By default iOS mutes app speech when the ring/silent
// switch is on — unacceptable for a blind user. The "playback" category (playsInSilentMode) keeps
// SLUH audible, ducks music instead of stopping it and keeps speaking with the screen locked
// (UIBackgroundModes: audio). Android needs nothing here: TTS uses the media/accessibility stream.
import { Platform } from 'react-native';

let configured = false;

export async function configureSpeechAudio(force = false): Promise<boolean> {
  if (Platform.OS !== 'ios' || (configured && !force)) return configured;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { setAudioModeAsync } = require('expo-audio') as typeof import('expo-audio');
    await setAudioModeAsync({
      playsInSilentMode: true,
      interruptionMode: 'duckOthers',
      allowsRecording: false,
      shouldPlayInBackground: true,
      shouldRouteThroughEarpiece: false,
    });
    configured = true;
  } catch {
    configured = false;
  }
  return configured;
}
