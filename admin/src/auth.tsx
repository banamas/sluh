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
}

const Ctx = createContext<AuthCtx>({ me: null, loading: true, login: async () => undefined, register: async () => undefined, logout: () => undefined });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getToken()) {
      setLoading(false);
      return;
    }
    api<Me>('/users/me')
      .then(setMe)
      .catch(() => setToken(null))
      .finally(() => setLoading(false));
  }, []);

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

  return <Ctx.Provider value={{ me, loading, login, register, logout }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
