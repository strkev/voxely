import { useEffect, useState } from "react";
import { useRouter } from '@/lib/router';
import { useAuthStore } from "@/store/useAuthStore";
import { ShieldCheck, Server, Smartphone, LogIn, UserPlus } from '@/lib/icons';

import Image from '@/lib/img';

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
    <div className="min-h-[calc(100vh-64px)] flex flex-col items-center justify-center px-4 py-16">
      {/* Hero */}
      <div className="max-w-2xl w-full text-center flex flex-col items-center gap-6 sm:gap-8">
        {/* Badge */}
        <span className="inline-flex items-center gap-1.5 bg-primary/8 border border-primary/15 text-primary text-xs font-semibold px-3 py-1 rounded-full">
          <ShieldCheck className="w-3.5 h-3.5" />
          End-to-end encrypted
        </span>

        <div className="flex items-center gap-3 sm:gap-6 justify-center">
          <Image src="/logo_192x192.png" alt="Voxely Logo" width={96} height={96} priority className="w-16 h-16 sm:w-24 sm:h-24 object-contain logo-dark-mode" />
          <h1 className="text-4xl sm:text-6xl md:text-7xl font-bold text-text-main tracking-tight leading-[1.1]">
            Voxely
          </h1>
        </div>

        <p className="text-base sm:text-lg text-text-muted leading-relaxed max-w-lg">
          Voice, video, screen sharing and chat with your friends —
          end-to-end encrypted, even in groups. Nothing is stored, nobody listens in.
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

      {/* Feature cards: what sets Voxely apart */}
      <div className="mt-12 sm:mt-20 grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-5 max-w-3xl w-full">
        {[
          {
            icon: <ShieldCheck className="w-5 h-5 text-primary" />,
            title: "Encrypted for everyone",
            desc: "Audio, video, screen and files are encrypted in your browser, also in group calls. The server never sees a key.",
          },
          {
            icon: <Server className="w-5 h-5 text-primary" />,
            title: "Your own server",
            desc: "One self-hosted program, no trackers and no third-party services in between.",
          },
          {
            icon: <Smartphone className="w-5 h-5 text-primary" />,
            title: "Install it like an app",
            desc: "Add Voxely to your home screen or desktop and get calls as push notifications.",
          },
        ].map(({ icon, title, desc }) => (
          <div
            key={title}
            className="bg-surface border border-line-subtle rounded-2xl p-6 shadow-flat flex flex-col gap-3 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md cursor-default"
          >
            <div className="w-9 h-9 rounded-xl bg-primary/8 flex items-center justify-center">
              {icon}
            </div>
            <h3 className="font-semibold text-text-main text-sm">{title}</h3>
            <p className="text-text-muted text-xs leading-relaxed">{desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
