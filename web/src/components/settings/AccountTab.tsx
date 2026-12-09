import React, { useState } from 'react';
import { useRouter } from '@/lib/router';
import { useAuthStore } from '@/store/useAuthStore';
import { isAcceptablePassword } from '@/lib/password-strength';
import { PasswordStrengthMeter } from '@/components/ui/PasswordStrengthMeter';
import { DeleteAccountModal } from '@/components/settings/DeleteAccountModal';
import { DevicesSection } from '@/components/settings/DevicesSection';
import { InvitesSection } from '@/components/settings/InvitesSection';
import { Check, Loader2, Trash2 } from '@/lib/icons';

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

    const [deleteError, setDeleteError] = useState<string | null>(null);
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
                    <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Password & Security</h4>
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
                                className="w-full h-12 px-4 rounded-2xl border border-line-subtle bg-surface-2 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-sm font-semibold"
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
                                        className="w-full h-12 px-4 rounded-2xl border border-line-subtle bg-surface-2 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-sm font-semibold"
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
                                        className="w-full h-12 px-4 rounded-2xl border border-primary/20 bg-primary/5 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-sm font-semibold"
                                        required
                                    />
                                </div>

                                <button
                                    type="button"
                                    onClick={handlePasswordUpdate}
                                    disabled={profileLoading || !currentPassword || !confirmPassword}
                                    className="w-full h-12 mt-4 rounded-2xl bg-primary text-white text-sm font-bold shadow-lg shadow-primary/20 hover:bg-primary-hover active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                                >
                                    {profileLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Save New Password'}
                                </button>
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

                <div className="h-px bg-surface-2" />

                <DevicesSection refreshKey={devicesVersion} />

                <InvitesSection />

                <div className="h-px bg-surface-2" />

                <div className="space-y-4">
                    <h4 className="text-xs font-bold text-text-muted uppercase tracking-widest px-1">Account Actions</h4>
                    <div className="group relative p-6 bg-danger-soft/50 rounded-[28px] border border-danger-line backdrop-blur-sm transition-all hover:bg-danger-soft overflow-hidden">
                        {/* Decorative background element */}
                        <div className="absolute -right-6 -top-6 w-24 h-24 bg-danger-strong/5 rounded-full blur-2xl group-hover:scale-150 transition-transform duration-500 pointer-events-none" />

                        <div className="relative space-y-5">
                            <div className="flex items-start gap-4">
                                <div className="w-10 h-10 rounded-2xl bg-surface flex items-center justify-center shadow-sm border border-danger-line shrink-0">
                                    <Trash2 className="w-5 h-5 text-danger transition-transform group-hover:rotate-12" />
                                </div>
                                <div>
                                    <h5 className="text-sm font-bold text-danger">Delete Account</h5>
                                    <p className="text-xs text-white-500/70 mt-1 leading-relaxed max-w-[340px]">
                                        Permanently remove your account and all associated data. This action is irreversible.
                                    </p>
                                </div>
                            </div>

                            <button
                                onClick={() => setShowDeleteModal(true)}
                                className="w-full h-12 rounded-2xl bg-surface text-danger text-xs font-bold shadow-sm border border-danger-line hover:border-red-600 hover:shadow-lg hover:shadow-red-500/20 active:scale-[0.98] transition-all flex items-center justify-center gap-2 group/btn"
                            >
                                Delete My Account
                            </button>
                        </div>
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
