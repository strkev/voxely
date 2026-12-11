import React, { useState } from 'react';
import { Modal, ModalCloseButton } from '@/components/ui/Modal';
import { useDevices } from '@/hooks/useDevices';
import { AudioTab } from '@/components/settings/AudioTab';
import { VideoTab } from '@/components/settings/VideoTab';
import { SharingTab } from '@/components/settings/SharingTab';
import { InterfaceTab } from '@/components/settings/InterfaceTab';
import { SoundsTab } from '@/components/settings/SoundsTab';
import { ProfileTab } from '@/components/settings/ProfileTab';
import { AccountTab } from '@/components/settings/AccountTab';
import { SettingsNavButton } from '@/components/ui/SettingsNavButton';
import { Settings, Mic, Video, Monitor, Palette, Bell, User } from '@/lib/icons';
import { useAuthStore } from '@/store/useAuthStore';
import type { SettingsTab } from '@/store/useUIStore';

type TabId = Exclude<SettingsTab, 'profile'>;

interface SettingsModalProps {
    onClose: () => void;
    /** 'profile' is kept for old callers: profile and account share one tab now. */
    defaultTab?: SettingsTab;
}

const tabs: { id: TabId; label: string; icon: React.ElementType }[] = [
    { id: 'audio', label: 'Voice & Audio', icon: Mic },
    { id: 'video', label: 'Video', icon: Video },
    { id: 'sharing', label: 'Screen Share', icon: Monitor },
    { id: 'interface', label: 'Interface', icon: Palette },
    { id: 'sounds', label: 'Notifications & Sounds', icon: Bell },
    { id: 'account', label: 'Profile & Account', icon: User },
];

export function SettingsModal({ onClose, defaultTab }: SettingsModalProps) {
    const { user } = useAuthStore();
    const devices = useDevices();

    const [activeTab, setActiveTab] = useState<TabId>(defaultTab === 'profile' ? 'account' : defaultTab || 'audio');
    if (!user) return null;

    const renderTab = () => {
        switch (activeTab) {
            case 'audio':
                return (
                    <AudioTab
                        audioDevices={devices.audioDevices}
                        audioOutputDevices={devices.audioOutputDevices}
                    />
                );
            case 'video':
                return (
                    <VideoTab
                        videoDevices={devices.videoDevices}
                    />
                );
            case 'sharing':
                return <SharingTab />;
            case 'interface':
                return <InterfaceTab />;
            case 'sounds':
                return <SoundsTab />;
            case 'account':
                return (
                    <>
                        <ProfileTab />
                        <div className="h-px bg-line-subtle" />
                        <AccountTab onClose={onClose} />
                    </>
                );
            default:
                return null;
        }
    };

    return (
        <Modal
            onClose={onClose}
            label="Settings"
            className="bg-surface shadow-2xl max-w-4xl md:flex-row overflow-hidden h-[640px] max-h-[calc(100dvh-2rem)]"
        >
            {/* Sidebar (desktop) / header with icon bar (phone) */}
            <div className="w-full md:w-64 bg-surface-2 border-b md:border-b-0 md:border-r border-line-subtle flex flex-col shrink-0 md:h-full">
                <div className="px-5 pt-5 pb-3 md:p-8 flex items-center justify-between">
                    <h2 className="text-xl font-bold text-text-main flex items-center gap-2">
                        <Settings className="w-5 h-5 text-primary" />
                        Settings
                    </h2>
                    <ModalCloseButton onClick={onClose} className="md:hidden p-2" />
                </div>

                {/* Phone: one row of icons; the section name is the heading below */}
                <nav aria-label="Settings sections" className="md:hidden flex gap-1 px-3 pb-3 overflow-x-auto scrollbar-hide">
                    {tabs.map(tab => {
                        const active = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setActiveTab(tab.id)}
                                aria-label={tab.label}
                                aria-current={active ? 'page' : undefined}
                                title={tab.label}
                                className={`flex-1 min-w-11 h-11 flex items-center justify-center rounded-xl transition-colors ${active ? 'bg-surface text-primary shadow-sm' : 'text-text-muted hover:bg-tint hover:text-text-main'}`}
                            >
                                <tab.icon className="w-5 h-5" />
                            </button>
                        );
                    })}
                </nav>

                {/* Desktop: sidebar list */}
                <nav aria-label="Settings sections" className="hidden md:block flex-1 px-4 pt-2 pb-6 space-y-1 overflow-y-auto">
                    {tabs.map(tab => (
                        <SettingsNavButton
                            key={tab.id}
                            isActive={activeTab === tab.id}
                            onClick={() => setActiveTab(tab.id)}
                            icon={tab.icon}
                            label={tab.label}
                        />
                    ))}
                </nav>
            </div>

            {/* Content Area */}
            <div className="flex-1 flex flex-col min-w-0 bg-surface min-h-0">
                <div className="flex items-center justify-between px-5 py-3 md:px-8 md:py-6 border-b border-line-subtle shrink-0">
                    <h3 className="text-base font-bold text-text-main">
                        {tabs.find(t => t.id === activeTab)?.label}
                    </h3>
                    <ModalCloseButton onClick={onClose} className="hidden md:block p-2" />
                </div>

                <div className="flex-1 overflow-y-auto p-5 md:p-8 space-y-8 scroll-smooth overscroll-contain">
                    {renderTab()}
                </div>
            </div>
        </Modal>
    );
}
