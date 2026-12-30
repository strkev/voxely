import { useEffect, useState } from 'react';

/** The secret of a one-time link: in the URL fragment, so it never reaches a server log. */
export function useHashToken(): string {
    const read = () => window.location.hash.slice(1);
    const [token, setToken] = useState(read);
    useEffect(() => {
        const update = () => setToken(read());
        window.addEventListener('hashchange', update);
        return () => window.removeEventListener('hashchange', update);
    }, []);
    return token;
}
