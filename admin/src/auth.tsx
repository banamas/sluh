import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { api, getToken, post, setToken } from './api';

export interface Me {
  id: number;
  email: string;
  full_name: string;
  role: 'USER' | 'CAREGIVER' | 'ADMIN';
}

interface AuthCtx {
  me: Me | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { email: string; password: string; full_name: string; phone?: string }) => Promise<void>;
  logout: () => void;
  demoLogin: (role: 'ADMIN' | 'CAREGIVER') => Promise<void>;
}

const Ctx = createContext<AuthCtx>({
  me: null,
  loading: true,
  login: async () => undefined,
  register: async () => undefined,
  logout: () => undefined,
  demoLogin: async () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const invite = new URLSearchParams(window.location.search).get('invite');
    const start = getToken()
      ? api<Me>('/users/me').catch(() => {
          setToken(null);
          return null;
        })
      : Promise.resolve(null);
    start
      .then(async (user) => {
        if (user) return setMe(user);
        // Public demo stand: open straight away, no sign-in (unless someone follows an invite link).
        if (!invite) {
          try {
            await demoLoginInner('ADMIN');
          } catch {
            // demo access is off on this server: show the normal sign-in form
          }
        }
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const demoLoginInner = async (role: 'ADMIN' | 'CAREGIVER') => {
    const r = await post<{ access_token: string; user: Me }>('/auth/demo', { role });
    setToken(r.access_token);
    setMe(r.user);
  };

  const login = async (email: string, password: string) => {
    const r = await post<{ access_token: string; user: Me }>('/auth/login', { email, password });
    if (r.user.role === 'USER') throw new Error('Панель доступна администраторам и помощникам (опекунам).');
    setToken(r.access_token);
    setMe(r.user);
  };

  /** Web registration is for helpers only; the assisted person registers in the mobile app. */
  const register = async (data: { email: string; password: string; full_name: string; phone?: string }) => {
    const r = await post<{ access_token: string; user: Me }>('/auth/register', { ...data, role: 'CAREGIVER', phone: data.phone || null });
    setToken(r.access_token);
    setMe(r.user);
  };

  const logout = () => {
    setToken(null);
    setMe(null);
  };

  return <Ctx.Provider value={{ me, loading, login, register, logout, demoLogin: demoLoginInner }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
