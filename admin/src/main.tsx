import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { api, API_URL } from './api';
import { AuthProvider, useAuth } from './auth';
import { Caregiver } from './pages/Caregiver';
import { Icon, SoundMark } from './pages/caregiver/icons';
import { Beacons } from './pages/Beacons';
import { MapEditor } from './pages/MapEditor';
import { MapStatus } from './pages/MapStatus';
import { Reports } from './pages/Reports';
import { Stats } from './pages/Stats';
import './styles.css';

function Login() {
  const { login, register, demoLogin } = useAuth();
  const invite = new URLSearchParams(window.location.search).get('invite');
  const [mode, setMode] = useState<'login' | 'register'>(invite ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const reg = mode === 'register';
  return (
    <div className="cg-app">
      <div className="cg-login">
        <div className="cg-login-hero">
          <SoundMark size={44} />
          <div className="word">SLUH</div>
          <p>Голосовой помощник для незрячих и слабовидящих людей. Здесь близкие видят, где человек сейчас, куда идёт, и сразу узнают об SOS.</p>
        </div>
        <form
          className="login card cg-login-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr(null);
            try {
              if (reg) await register({ email, password, full_name: name, phone });
              else await login(email, password);
            } catch (er: any) {
              setErr(er.message);
            }
          }}
        >
          <h1 style={{ fontSize: 22, fontWeight: 800 }}>{reg ? 'Стать помощником' : 'Вход в кабинет'}</h1>
          {invite ? <div className="pill good">Вас пригласили стать доверенным контактом. Код: {invite}</div> : null}
          <div className="row" role="tablist" aria-label="Вход или регистрация">
            <button type="button" role="tab" aria-selected={!reg} className={!reg ? 'primary' : ''} onClick={() => setMode('login')}>
              Вход
            </button>
            <button type="button" role="tab" aria-selected={reg} className={reg ? 'primary' : ''} onClick={() => setMode('register')}>
              Регистрация помощника
            </button>
          </div>
          {reg ? (
            <>
              <label>
                Имя (его увидит пользователь при подтверждении)
                <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
              </label>
              <label>
                Телефон (для звонка из SOS)
                <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
              </label>
            </>
          ) : null}
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </label>
          <label>
            Пароль{reg ? ' (не короче 8 символов)' : ''}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={reg ? 'new-password' : 'current-password'} minLength={reg ? 8 : 1} required />
          </label>
          {err ? (
            <div className="error" role="alert">
              {err}
            </div>
          ) : null}
          <button className="primary" type="submit">
            {reg ? 'Зарегистрироваться' : 'Войти'}
          </button>
          <div className="row">
            <button type="button" onClick={() => demoLogin('ADMIN').catch((er) => setErr(er.message))}>
              Демо: администратор
            </button>
            <button type="button" onClick={() => demoLogin('CAREGIVER').catch((er) => setErr(er.message))}>
              Демо: помощник
            </button>
          </div>
          <div className="muted" style={{ fontSize: 13 }}>
            Демо без пароля работает, если на сервере включён DEMO_OPEN_ACCESS. API: {API_URL}
          </div>
        </form>
      </div>
    </div>
  );
}

function Users() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    api('/admin/users/all').then(setRows).catch(() => setRows([]));
  }, []);
  return (
    <>
      <h1>Пользователи</h1>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Имя</th>
              <th>Email</th>
              <th>Роль</th>
              <th>Телефон</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id}>
                <td>{u.id}</td>
                <td>
                  {u.full_name} {u.is_demo ? <span className="pill demo">DEMO</span> : null}
                </td>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>{u.phone ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Shell() {
  const { me, loading, logout, demoLogin } = useAuth();
  const isDemo = !!me?.email?.endsWith('@demo.sluh.kz');
  if (loading) return <div className="main">Загрузка…</div>;
  if (!me) return <Login />;
  const admin = me.role === 'ADMIN';
  const link = ({ isActive }: { isActive: boolean }) => `nav${isActive ? ' active' : ''}`;
  if (!admin) {
    // Helpers get a calm single-purpose layout (works as a home-screen app on a phone).
    return (
      <div className="cg-app">
        <header className="cg-topbar">
          <a className="cg-brand" href="/caregiver" aria-label="SLUH — кабинет помощника">
            <SoundMark />
            <div>
              <div className="word">SLUH</div>
              <div className="sub">кабинет помощника</div>
            </div>
          </a>
          <span className="spacer" />
          <div className="cg-user">
            <span className="name">{me.full_name}</span>
            {isDemo ? (
              <button className="cg-btn small ghost" onClick={() => demoLogin('ADMIN').catch(() => undefined)}>
                Открыть админ-панель
              </button>
            ) : null}
            <button className="cg-btn small ghost" onClick={logout}>
              <Icon name="logout" size={18} /> Выйти
            </button>
          </div>
        </header>
        <main className="cg-page">
          <Routes>
            <Route path="/caregiver" element={<Caregiver />} />
            <Route path="*" element={<Navigate to="/caregiver" replace />} />
          </Routes>
        </main>
      </div>
    );
  }
  return (
    <div className="app">
      <nav className="side" aria-label="Разделы">
        <div className="brand">
          SLUH<small>{admin ? 'администратор' : 'помощник'}</small>
        </div>
        {admin ? (
          <>
            <NavLink to="/map-status" className={link}>
              Состояние карты SLUH
            </NavLink>
            <NavLink to="/map" className={link}>
              Карта и объекты
            </NavLink>
            <NavLink to="/beacons" className={link}>
              Маячки
            </NavLink>
            <NavLink to="/reports" className={link}>
              Сообщения
            </NavLink>
            <NavLink to="/stats" className={link}>
              Статистика
            </NavLink>
          </>
        ) : null}
        <NavLink to="/caregiver" className={link}>
          Кабинет помощника
        </NavLink>
        {admin ? (
          <NavLink to="/users" className={link}>
            Пользователи
          </NavLink>
        ) : null}
        <div style={{ flex: 1 }} />
        <div className="muted" style={{ fontSize: 13 }}>
          {me.full_name}
        </div>
        {isDemo ? <button onClick={() => demoLogin('CAREGIVER').catch(() => undefined)}>Открыть как помощник</button> : null}
        <button onClick={logout}>Выйти</button>
      </nav>
      <main className="main">
        <Routes>
          {admin ? (
            <>
              <Route path="/map" element={<MapEditor />} />
              <Route path="/map-status" element={<MapStatus />} />
              <Route path="/beacons" element={<Beacons />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/stats" element={<Stats />} />
              <Route path="/users" element={<Users />} />
            </>
          ) : null}
          <Route path="/caregiver" element={<Caregiver />} />
          <Route path="*" element={<Navigate to={admin ? '/map' : '/caregiver'} replace />} />
        </Routes>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </AuthProvider>
  </StrictMode>,
);
