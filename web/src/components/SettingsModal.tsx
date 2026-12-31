import React, { useState } from 'react';
import { Modal, ModalCloseButton } from '@/components/ui/Modal';
import { useDevices } from '@/hooks/useDevices';
import { DevicesTab } from '@/components/settings/MediaDevicesTab';
import { InterfaceTab } from '@/components/settings/InterfaceTab';
import { SoundsTab } from '@/components/settings/SoundsTab';
import { PrivacyNotice } from '@/components/settings/PrivacyNotice';
import { ProfileTab } from '@/components/settings/ProfileTab';
import { SecurityTab } from '@/components/settings/SecurityTab';
import { InvitesSection } from '@/components/settings/InvitesSection';
import { SettingsNavButton } from '@/components/ui/SettingsNavButton';
import { SettingsToggle } from '@/components/ui/SettingsToggle';
import { toast } from '@/lib/toast';
import { CheckCheck, Settings, Mic, Palette, Bell, User, Lock, ChevronRight, ChevronLeft, ShieldCheck } from '@/lib/icons';
import { useAuthStore } from '@/store/useAuthStore';
import type { SettingsTab } from '@/store/useUIStore';

type TabId = Exclude<SettingsTab, 'profile' | 'security'>;

interface SettingsModalProps {
    onClose: () => void;
    /** 'profile' is kept for old callers: profile and account share one tab. 'security' opens Login & Security. */
    defaultTab?: SettingsTab;
}

const tabs: { id: TabId; label: string; icon: React.ElementType }[] = [
    { id: 'devices', label: 'Devices', icon: Mic },
    { id: 'interface', label: 'Interface', icon: Palette },
    { id: 'sounds', label: 'Notifications & Sounds', icon: Bell },
    { id: 'account', label: 'Profile & Account', icon: User },
];

export function SettingsModal({ onClose, defaultTab }: SettingsModalProps) {
    const { user, guestRoomId, readReceipts, setReadReceipts } = useAuthStore();
    const visibleTabs = guestRoomId ? tabs.filter(t => t.id !== 'account') : tabs;
    const devices = useDevices();

    const [activeTab, setActiveTab] = useState<TabId>(
        defaultTab === 'profile' || defaultTab === 'security' ? 'account' : defaultTab || 'devices',
    );
    // Login & Security is a page inside the Account tab.
    const [securityOpen, setSecurityOpen] = useState(defaultTab === 'security');
    const [privacyOpen, setPrivacyOpen] = useState(false);
    if (!user) return null;

    const selectTab = (id: TabId) => {
        setActiveTab(id);
        setSecurityOpen(false);
    };

    const renderTab = () => {
        switch (activeTab) {
            case 'devices':
                return (
                    <DevicesTab
                        audioDevices={devices.audioDevices}
                        audioOutputDevices={devices.audioOutputDevices}
                        videoDevices={devices.videoDevices}
                    />
                );
            case 'interface':
                return <InterfaceTab />;
            case 'sounds':
                return <SoundsTab />;
            case 'account':
                if (securityOpen) return <SecurityTab onClose={onClose} />;
                return (
                    <>
                        <ProfileTab />
                        <div className="h-px bg-line-subtle" />
                        <InvitesSection />
                        <div className="h-px bg-line-subtle" />
                        <SettingsToggle
                            icon={CheckCheck}
                            label="Read receipts"
                            description="Others see whether you have read their messages, and you see it of them. Off means neither."
                            value={readReceipts}
                            onChange={() => void setReadReceipts(!readReceipts).then(err => { if (err) toast.error(err); })}
                        />
                        <button
                            type="button"
                            onClick={() => setSecurityOpen(true)}
                            className="w-full flex items-center gap-3 p-4 rounded-2xl border border-line-subtle bg-surface-2 hover:bg-tint transition-colors text-left"
                        >
                            <div className="w-10 h-10 shrink-0 rounded-2xl bg-surface flex items-center justify-center shadow-sm">
                                <Lock className="w-5 h-5 text-primary" />
                            </div>
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-bold text-text-main">Login & Security</p>
                                <p className="text-xs text-text-muted">Password, signed-in devices, delete account</p>
                            </div>
                            <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setPrivacyOpen(true)}
                            className="w-full flex items-center gap-3 p-4 rounded-2xl border border-line-subtle bg-surface-2 hover:bg-tint transition-colors text-left"
                        >
                            <div className="w-10 h-10 shrink-0 rounded-2xl bg-surface flex items-center justify-center shadow-sm">
                                <ShieldCheck className="w-5 h-5 text-primary" />
                            </div>
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-bold text-text-main">Privacy notice</p>
                                <p className="text-xs text-text-muted">What is stored, how and when</p>
                            </div>
                            <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                        </button>
                        {privacyOpen && <PrivacyNotice onClose={() => setPrivacyOpen(false)} />}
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
                    {visibleTabs.map(tab => {
                        const active = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => selectTab(tab.id)}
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
                    {visibleTabs.map(tab => (
                        <SettingsNavButton
                            key={tab.id}
                            isActive={activeTab === tab.id}
                            onClick={() => selectTab(tab.id)}
                            icon={tab.icon}
                            label={tab.label}
                        />
                    ))}
                </nav>
            </div>

            {/* Content Area */}
            <div className="flex-1 flex flex-col min-w-0 bg-surface min-h-0">
                <div className="flex items-center justify-between px-5 py-3 md:px-8 md:py-6 border-b border-line-subtle shrink-0">
                    {activeTab === 'account' && securityOpen ? (
                        <button
                            type="button"
                            onClick={() => setSecurityOpen(false)}
                            aria-label="Back to Profile & Account"
                            className="flex items-center gap-1 -ml-1 text-base font-bold text-text-main hover:text-primary transition-colors"
                        >
                            <ChevronLeft className="w-5 h-5" />
                            Login & Security
                        </button>
                    ) : (
                        <h3 className="text-base font-bold text-text-main">
                            {tabs.find(t => t.id === activeTab)?.label}
                        </h3>
                    )}
                    <ModalCloseButton onClick={onClose} className="hidden md:block p-2" />
                </div>

                <div className="flex-1 overflow-y-auto p-5 md:p-8 space-y-8 scroll-smooth overscroll-contain">
                    {renderTab()}
                </div>
            </div>
        </Modal>
    );
}
