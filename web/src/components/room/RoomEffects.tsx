import { useAudioProcessing } from '@/hooks/useAudioProcessing';
import { useVirtualBackground } from '@/hooks/useVirtualBackground';
import { useVideoQualitySync } from '@/hooks/useVideoQualitySync';
import { useDeviceSync } from '@/hooks/useDeviceSync';
import { useSpatialAudio } from '@/hooks/useSpatialAudio';

export function RoomEffects() {
    useAudioProcessing();
    useVirtualBackground();
    useVideoQualitySync();
    useDeviceSync();
    useSpatialAudio();

    return null;
}
