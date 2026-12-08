/**
 * Media device preferences that survive browser restarts.
 *
 * Device ids are not stable everywhere: Safari and Firefox hand out new ids
 * per session or after permission changes, and devices get unplugged. A stale
 * id used as an `exact` constraint makes getUserMedia fail, which is why the
 * microphone sometimes had to be re-selected by hand. We therefore remember
 * the label as well and resolve the preference against the devices that
 * actually exist right now; if nothing matches, the system default is used.
 */

export type InputKind = 'audioinput' | 'videoinput' | 'audiooutput';

async function listDevices(kind: InputKind): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
        return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === kind && d.deviceId !== '');
    } catch {
        return [];
    }
}

/**
 * Returns the id of the preferred device if it is present (by id, or by label
 * when the browser rotated ids), otherwise undefined (= system default).
 */
export async function resolvePreferredDevice(kind: InputKind, id: string | null, label: string | null): Promise<string | undefined> {
    if (!id && !label) return undefined;
    const devices = await listDevices(kind);
    if (id && id !== 'default' && devices.some(d => d.deviceId === id)) return id;
    if (label) {
        const byLabel = devices.find(d => d.label === label && d.deviceId !== 'default');
        if (byLabel) return byLabel.deviceId;
    }
    return undefined;
}

/**
 * Maps the active device id reported by LiveKit ('' / 'default' / undefined
 * when the system default is in use) to the concrete device in the list, so
 * the UI can show which microphone/camera is really used.
 */
export function concreteDeviceId(devices: MediaDeviceInfo[], activeId: string | undefined | null): string {
    const real = devices.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications');
    if (activeId && activeId !== 'default' && real.some(d => d.deviceId === activeId)) return activeId;
    // Chrome lists a virtual "default" entry that shares the groupId of the real device.
    const def = devices.find(d => d.deviceId === 'default');
    if (def) {
        const match = real.find(d => d.groupId === def.groupId);
        if (match) return match.deviceId;
    }
    // Safari/Firefox: the first device is the system default.
    return real[0]?.deviceId ?? '';
}
