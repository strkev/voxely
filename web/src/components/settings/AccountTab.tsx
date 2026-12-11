import React, { useState } from 'react';
import { useRouter } from '@/lib/router';
import { useAuthStore } from '@/store/useAuthStore';
import { isAcceptablePassword } from '@/lib/password-strength';
import { PasswordStrengthMeter } from '@/components/ui/PasswordStrengthMeter';
import { DeleteAccountModal } from '@/components/settings/DeleteAccountModal';
import { DevicesSection } from '@/components/settings/DevicesSection';
import { InvitesSection } from '@/components/settings/InvitesSection';
import { Check, Loader2, Trash2 } from '@/lib/icons';
import { Button } from '@/components/ui/Button';

interface AccountTabProps {
    onClose: () => void;
}

export function AccountTab({ onClose }: AccountTabProps) {
    const router = useRouter();
    const { user, changePassword, deleteAccount } = useAuthStore();

    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [devicesVersion, setDevicesVersion] = useState(0);
    const [profileLoading, setProfileLoading] = useState(false);
    const [profileError, setProfileError] = useState('');
    const [profileSuccess, setProfileSuccess] = useState('');

    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    if (!user) return null;

    const handlePasswordUpdate = async () => {
        setProfileLoading(true);
        setProfileError('');
        setProfileSuccess('');

        if (newPassword !== confirmPassword) {
            setProfileError('The new passwords do not match');
            setProfileLoading(false);
            return;
        }
        if (!newPassword) {
            setProfileError('No changes to save');
            setProfileLoading(false);
            return;
        }
        if (!isAcceptablePassword(newPassword, [user.name])) {
            setProfileError('Please choose a stronger password (at least “Medium”).');
            setProfileLoading(false);
            return;
        }
        if (!currentPassword) {
            setProfileError('Please enter your current password');
            setProfileLoading(false);
            return;
        }

        const result = await changePassword(currentPassword, newPassword);
        if (result.success) {
            setProfileSuccess('Password changed – all other devices were signed out');
            setCurrentPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setDevicesVersion(v => v + 1);
        } else {
            setProfileError(result.error || 'Error');
        }
        setProfileLoading(false);
    };

    const handleDeleteAccount = async (password: string) => {
        setDeleting(true);
        const err = await deleteAccount(password);
        setDeleting(false);
        if (err) {
            setDeleteError(err);
            return;
        }
        setShowDeleteModal(false);
        onClose();
        router.push('/');
    };

    return (
        <>
            <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 space-y-8">
                <div className="space-y-6">
                    <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Password</h4>
                    <div className="space-y-4">
                        <div className="space-y-2">
                            <label htmlFor="new-password" className="text-xs font-bold text-text-muted ml-1">New Password</label>
                            <input
                                id="new-password"
                                type="password"
                                value={newPassword}
                                onChange={(e) => {
                                    setNewPassword(e.currentTarget.value);
                                    setProfileSuccess('');
                                    setProfileError('');
                                }}
                                placeholder="••••••••"
                                autoComplete="new-password"
                                aria-describedby="new-password-strength"
                                className="w-full h-12 px-4 rounded-2xl border border-line-subtle bg-surface-2 focus:bg-surface focus:outline-none focus:border-primary transition-all text-sm font-semibold"
                            />
                            <PasswordStrengthMeter id="new-password-strength" password={newPassword} userInputs={[user.name]} />
                        </div>
                        {newPassword.length > 0 && (
                            <>
                                <div className="space-y-2">
                                    <label htmlFor="confirm-password" className="text-xs font-bold text-text-muted ml-1">Repeat New Password</label>
                                    <input
                                        id="confirm-password"
                                        type="password"
                                        autoComplete="new-password"
                                        value={confirmPassword}
                                        onChange={(e) => {
                                            setConfirmPassword(e.currentTarget.value);
                                            setProfileSuccess('');
                                            setProfileError('');
                                        }}
                                        placeholder="••••••••"
                                        className="w-full h-12 px-4 rounded-2xl border border-line-subtle bg-surface-2 focus:bg-surface focus:outline-none focus:border-primary transition-all text-sm font-semibold"
                                    />
                                </div>
                                <div className="space-y-2">
                                    <label htmlFor="current-password" className="text-xs font-bold text-primary ml-1">Current Password Required</label>
                                    <input
                                        id="current-password"
                                        type="password"
                                        value={currentPassword}
                                        onChange={(e) => {
                                            setCurrentPassword(e.currentTarget.value);
                                            setProfileSuccess('');
                                            setProfileError('');
                                        }}
                                        placeholder="Enter current password to continue"
                                        className="w-full h-12 px-4 rounded-2xl border border-primary/20 bg-primary/5 focus:bg-surface focus:outline-none focus:border-primary transition-all text-sm font-semibold"
                                        required
                                    />
                                </div>

                                <Button
                                    size="md"
                                    className="w-full mt-4"
                                    onClick={handlePasswordUpdate}
                                    disabled={profileLoading || !currentPassword || !confirmPassword}
                                >
                                    {profileLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Save New Password'}
                                </Button>
                                <p className="text-xs text-text-muted text-center">All other devices will be signed out.</p>
                            </>
                        )}
                    </div>
                </div>

                {(profileError || profileSuccess) && (
                    <div className="space-y-4">
                        {profileError && <div className="p-3 bg-danger-soft text-danger rounded-2xl text-xs text-center">{profileError}</div>}
                        {profileSuccess && <div className="p-3 bg-success-soft text-success rounded-2xl text-xs text-center flex items-center justify-center gap-2"><Check className="w-4 h-4" />{profileSuccess}</div>}
                    </div>
                )}

                <div className="h-px bg-line-subtle" />

                <DevicesSection refreshKey={devicesVersion} />

                <InvitesSection />

                <div className="h-px bg-line-subtle" />

                {/* Same look as the other sections; the confirmation dialog carries the warning. */}
                <div className="space-y-3">
                    <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Delete Account</h4>
                    <div className="flex items-center justify-between gap-4 p-4 rounded-2xl border border-line-subtle bg-surface-2">
                        <p className="text-xs text-text-muted leading-relaxed">
                            Removes your account and all its data permanently.
                        </p>
                        <Button variant="secondary" size="compact" className="shrink-0" onClick={() => setShowDeleteModal(true)}>
                            <Trash2 className="w-4 h-4" /> Delete…
                        </Button>
                    </div>
                </div>
            </div>

            {showDeleteModal && (
                <DeleteAccountModal
                    onConfirm={handleDeleteAccount}
                    onCancel={() => {
                        setShowDeleteModal(false);
                        setDeleteError(null);
                    }}
                    deleting={deleting}
                    error={deleteError}
                />
            )}
        </>
    );
}
