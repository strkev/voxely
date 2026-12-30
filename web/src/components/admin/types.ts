// Shapes of the /api/admin/* responses.

export interface Service { name: string; memory: number; cpu?: number; running: boolean; detected: boolean }
export interface System {
    available: boolean; cores: number; cpu: number | null; load: [number, number, number];
    memTotal: number; memUsed: number; swapTotal: number; swapUsed: number;
    diskTotal: number; diskFree: number; netRx: number | null; netTx: number | null;
    uptime: number; services: Service[];
}
export interface Sample { at: string; cpu: number | null; memUsed: number; netRx: number | null; netTx: number | null; online: number; inRooms: number; rooms: number }
export interface Overview {
    users: {
        total: number; new7d: number; new30d: number; active24h: number; active7d: number;
        rooms: number; openInvites: number; databaseSize: number;
    };
    growth: { day: string; total: number; registered: number }[];
    /** People without an account, per day: links created and links used. */
    guests: { day: string; invited: number; joined: number }[];
    realtime: { onlineUsers: number; guests: number; connections: number; rooms: number; inRooms: number; ringingCalls: number; activeToday: number };
    system?: System;
    history?: Sample[];
    livekit?: boolean;
    process?: { version: string; goVersion: string; startedAt: string; goroutines: number; heapAlloc: number; sys: number };
}
export interface UpdateStatus { state: 'requested' | 'running' | 'done' | 'failed'; from?: string; to?: string; step?: string; message?: string; by?: string; at: string }
export interface UpdateInfo {
    current: string; latest?: string; available: boolean; releaseUrl?: string; publishedAt?: string;
    checkedAt?: string; error?: string; helper: boolean; status?: UpdateStatus;
}
export interface AdminUser {
    id: string; name: string; avatarColor: string; createdAt: string; lastActiveAt: string | null;
    canInvite: boolean; isAdmin: boolean;
    invitedBy: string | null; online: boolean;
}

export interface ClientError {
    id: string; message: string; source: string; stack?: string;
    pages: string[] | null; browsers: string[] | null;
    count: number; firstSeen: string; lastSeen: string;
}
