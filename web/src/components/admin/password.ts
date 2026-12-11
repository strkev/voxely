import { useAuthStore } from '@/store/useAuthStore';
import { passwordProof } from '@/lib/e2ee/account';

/** The admin's own password, turned into what the server checks (login key). */
export async function proofOrPassword(password: string): Promise<string> {
    const me = useAuthStore.getState().user;
    if (!me) return password;
    try {
        return await passwordProof(me.name, password);
    } catch {
        return password;
    }
}
