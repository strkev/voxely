import { useSettingsStore } from '@/store/useSettingsStore';
import { useAuthStore } from '@/store/useAuthStore';
import { SettingsToggle } from '@/components/ui/SettingsToggle';
import { Bell } from '@/lib/icons';
import { NotificationsSection } from '@/components/settings/NotificationsSection';

export function SoundsTab() {
    const soundsEnabled = useSettingsStore(s => s.soundsEnabled);
    const setSoundsEnabled = useSettingsStore(s => s.setSoundsEnabled);

    const isGuest = useAuthStore(s => !!s.guestRoomId);

    return (
        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 space-y-3">
            {!isGuest && <NotificationsSection />}
            <SettingsToggle
                label="Enable Interface Sounds"
                description="Sounds for joining, muting and calls"
                value={soundsEnabled}
                onChange={() => setSoundsEnabled(!soundsEnabled)}
                icon={Bell}
            />
        </div>
    );
}
