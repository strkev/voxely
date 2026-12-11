import { useEffect } from 'react';
import { useMediaDeviceSelect } from '@/lib/livekit-react';

type ShowToast = (msg: { id?: string; name: string; text: string }) => void;

/** Without any microphone the mic button is greyed out and explains why on click. */
export function useNoMicHint(handleShowToast: ShowToast) {
    const { devices: micDevices } = useMediaDeviceSelect({ kind: 'audioinput' });
    const hasNoMic = micDevices.length === 0;

    useEffect(() => {
        if (!hasNoMic) return;

        let micBtn: HTMLButtonElement | null = null;

        const handleClick = (e: MouseEvent) => {
            e.stopPropagation();
            e.preventDefault();
            handleShowToast({
                id: Date.now().toString(),
                name: 'System',
                text: 'No microphone found. Please check your settings or permissions.'
            });
        };

        const setup = () => {
            micBtn = document.querySelector('.lk-button-group > button:first-child') as HTMLButtonElement | null;
            if (micBtn && !micBtn.hasAttribute('data-mic-disabled')) {
                micBtn.setAttribute('data-mic-disabled', 'true');
                micBtn.style.opacity = '0.4';
                micBtn.style.filter = 'grayscale(100%)';
                micBtn.title = 'No microphone found';
                micBtn.addEventListener('click', handleClick, true);
            }
        };

        const interval = setInterval(setup, 500);
        setup();

        return () => {
            clearInterval(interval);
            if (micBtn) {
                micBtn.removeAttribute('data-mic-disabled');
                micBtn.style.opacity = '';
                micBtn.style.filter = '';
                micBtn.title = '';
                micBtn.removeEventListener('click', handleClick, true);
            }
        };
    }, [hasNoMic, handleShowToast]);
}
