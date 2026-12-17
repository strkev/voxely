import { useEffect, useState } from "react";
import { useRouter } from '@/lib/router';
import { useAuthStore } from "@/store/useAuthStore";
import { LogIn, UserPlus } from '@/lib/icons';

import Logo from '@/components/ui/Logo';

export default function Home() {
  const router = useRouter();
  const { user } = useAuthStore();
  const [mounted, setMounted] = useState(false);

  useEffect(() => { 
    const t = setTimeout(() => setMounted(true), 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (mounted && user) {
      router.replace('/dashboard');
    }
  }, [mounted, user, router]);

  if (!mounted) return null;

  /* ── LOGGED IN ───────────────────────────────────────────────── */
  if (user) {
    return null;
  }

  /* ── LOGGED OUT ──────────────────────────────────────────────── */
  return (
    <div className="min-h-[calc(100dvh-var(--header-height))] flex flex-col items-center justify-center px-4 py-16">
      {/* Hero */}
      <div className="max-w-2xl w-full text-center flex flex-col items-center gap-6 sm:gap-8">
        <div className="flex items-center gap-3 sm:gap-6 justify-center">
          <Logo className="w-16 h-16 sm:w-24 sm:h-24 shrink-0" />
          <h1 className="text-4xl sm:text-6xl md:text-7xl font-bold text-text-main tracking-tight leading-[1.1]">
            Voxely
          </h1>
        </div>

        <p className="text-base sm:text-lg text-text-muted leading-relaxed max-w-lg">
          Voice, video, screen sharing and chat with your friends.
        </p>

        {/* CTAs */}
        <div className="flex flex-col sm:flex-row gap-3 mt-2 w-full sm:max-w-sm">
          <button
            onClick={() => router.push("/register")}
            className="sm:flex-1 flex items-center justify-center gap-2 h-14 rounded-xl bg-primary text-white font-semibold text-base hover:bg-primary-hover transition-colors shadow-active-speaker"
          >
            <UserPlus className="w-4 h-4" />
            Create Account
          </button>
          <button
            onClick={() => router.push("/login")}
            className="sm:flex-1 flex items-center justify-center gap-2 h-14 rounded-xl bg-surface border border-line text-text-main font-semibold text-base hover:bg-surface-2 transition-colors shadow-flat"
          >
            <LogIn className="w-4 h-4" />
            Sign In
          </button>
        </div>
      </div>
    </div>
  );
}
