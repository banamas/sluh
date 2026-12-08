// Building blocks of the helper cabinet. Each block answers one question a helper has:
// "Is something wrong?" (SOS), "Where is she and is she fine?" (hero), "Where is she going?" (route),
// "What happened?" (events), "How do I connect / what do I see?" (invite, privacy).
import type { ReactNode } from 'react';
import { ago, dayLabel, EVENT_KIND, type Fresh, initials, meters, shortName, statusLine, time } from './format';
import { BatteryIcon, Icon } from './icons';

export function Avatar({ name, state, small }: { name?: string; state: string; small?: boolean }) {
  return (
    <div className={`cg-avatar ${state}${small ? ' sm' : ''}`} aria-hidden="true">
      {initials(name)}
    </div>
  );
}

export function FreshChip({ f }: { f: Fresh }) {
  return (
    <span className={`cg-chip ${f.state}`}>
      <span className={`cg-dot${f.state === 'live' ? ' pulse' : ''}`} />
      {f.state === 'live' || f.state === 'recent' || f.state === 'stale' ? `${f.short} · ${f.text.toLowerCase()}` : f.text}
    </span>
  );
}

// --- SOS -----------------------------------------------------------------------------------------
export function SosAlert({ s, now, place, onAck, onResolve }: { s: any; now: number; place?: string | null; onAck: () => void; onResolve: () => void }) {
  const acked = s.status === 'acknowledged';
  const since = ago(Math.max(0, (now - Date.parse(s.created_at)) / 1000));
  return (
    <section className={`cg-sos${acked ? ' ack' : ''}`} role="alert" aria-labelledby={`sos-${s.id}`}>
      <div className="cg-sos-head">
        <div className="cg-sos-icon">
          <Icon name="alert" size={30} />
        </div>
        <div style={{ display: 'grid', gap: 4 }}>
          <h2 id={`sos-${s.id}`}>
            {s.is_demo ? '[DEMO] ' : ''}
            {shortName(s.user_name)} {acked ? '— вы приняли SOS' : 'просит о помощи'}
          </h2>
          <div className="meta">
            Сигнал SOS в {time(s.created_at)} ({since}){s.queued_at ? ' · пришёл с задержкой: не было интернета' : ''}
            {s.battery_level != null ? ` · батарея ${Math.round(s.battery_level * 100)}%` : ''}
          </div>
        </div>
      </div>
      <div className="where">
        {s.lat != null ? (
          <>
            <strong>{place ?? 'Координаты получены'}</strong>
            <span>
              {s.lat.toFixed(5)}, {s.lon.toFixed(5)} · точность ±{Math.round(s.accuracy_m ?? 0)} м · измерены в {time(s.fix_at ?? s.created_at)}
              {s.fix_at ? ` (${ago(Math.max(0, (now - Date.parse(s.fix_at)) / 1000))})` : ''}
            </span>
            {s.map_url ? (
              <a href={s.map_url} target="_blank" rel="noreferrer">
                Открыть точку на карте ↗
              </a>
            ) : null}
          </>
        ) : (
          <strong>Координаты недоступны — позвоните и спросите, где он(а) находится</strong>
        )}
      </div>
      <div className="cg-sos-actions">
        {s.phone ? (
          <a className="cg-btn light big" href={`tel:${s.phone}`}>
            <Icon name="phone" /> Позвонить {s.phone}
          </a>
        ) : null}
        {!acked ? (
          <button className="cg-btn light big" onClick={onAck}>
            <Icon name="check" /> Принял(а), еду / звоню
          </button>
        ) : null}
        <button className="cg-btn big" style={{ background: 'rgb(0 0 0 / .22)', borderColor: 'rgb(255 255 255 / .5)', color: '#fff' }} onClick={onResolve}>
          Закрыть тревогу
        </button>
      </div>
      <div className="note">
        <span>SLUH не вызывает экстренные службы сам. При угрозе жизни:</span>
        <a className="cg-btn small light" href="tel:112">
          <Icon name="phone" size={18} /> Позвонить 112
        </a>
      </div>
    </section>
  );
}

// --- who / where / how ------------------------------------------------------------------------------
export function PersonHero({ u, f, place, onCenter }: { u: any; f: Fresh; place: string | null; onCenter: () => void }) {
  const st = statusLine(u);
  const ar = u.active_route;
  const avatarState = st.tone === 'sos' ? 'sos' : f.state === 'live' ? 'live' : f.state === 'recent' ? 'recent' : '';
  const battery = u.battery_level != null ? Math.round(u.battery_level * 100) : null;
  return (
    <section className="cg-card cg-hero" aria-labelledby="cg-person-name">
      <div className="cg-hero-top">
        <Avatar name={u.name} state={avatarState} />
        <div className="cg-hero-name">
          <span className="cg-eyebrow">{u.relation ? `Подопечный · ${u.relation}` : 'Подопечный'}</span>
          <h2 id="cg-person-name">{u.name}</h2>
          <div aria-live="polite">
            <FreshChip f={f} />
          </div>
        </div>
      </div>

      <div className={`cg-status ${st.tone}`} aria-live="polite">
        <div className="ico">
          <Icon name={st.tone === 'sos' ? 'alert' : st.tone === 'go' ? 'nav' : st.tone === 'ok' ? 'flag' : 'pin'} />
        </div>
        <div>
          <div className="line1">{st.title}</div>
          <div className="line2">
            {f.state === 'paused' || f.state === 'none'
              ? f.text
              : place
                ? `${f.state === 'stale' ? 'Последнее известное место' : 'Сейчас'}: ${place}`
                : 'Место уточняется…'}
            {ar?.eta_at && st.tone === 'go' ? ` · прибытие около ${time(ar.eta_at)}` : ''}
          </div>
        </div>
      </div>

      <div className="cg-facts">
        <div className={`cg-fact${battery != null && battery <= 20 ? ' bad' : battery != null && battery <= 35 ? ' warn' : ''}`}>
          <span className="ico">
            <BatteryIcon level={u.battery_level} />
          </span>
          <div>
            <div className="v num">{battery != null ? `${battery}%` : '—'}</div>
            <div className="l">заряд телефона</div>
          </div>
        </div>
        <div className={`cg-fact${(u.location?.accuracy_m ?? 0) > 30 ? ' warn' : ''}`}>
          <span className="ico">
            <Icon name="target" />
          </span>
          <div>
            <div className="v num">{u.location ? `±${Math.round(u.location.accuracy_m ?? 0)} м` : '—'}</div>
            <div className="l">точность GPS{u.location?.source === 'demo' ? ' · демо' : ''}</div>
          </div>
        </div>
        <div className={`cg-fact${u.client_state === 'background' ? ' warn' : ''}`}>
          <span className="ico">
            <Icon name="app" />
          </span>
          <div>
            <div className="v">{u.client_state === 'background' ? 'Свёрнуто' : u.client_state === 'foreground' ? 'Открыто' : '—'}</div>
            <div className="l">{u.client_state === 'background' ? 'обновления реже' : 'приложение SLUH'}</div>
          </div>
        </div>
        <div className="cg-fact">
          <span className="ico">
            <Icon name="clock" />
          </span>
          <div>
            <div className="v num">{u.location?.updated_at ? time(u.location.updated_at) : '—'}</div>
            <div className="l">последняя точка</div>
          </div>
        </div>
      </div>

      <div className="cg-actions">
        {u.phone ? (
          <a className="cg-btn primary big" href={`tel:${u.phone}`}>
            <Icon name="phone" /> Позвонить
          </a>
        ) : null}
        {u.location ? (
          <button
            className="cg-btn big"
            onClick={() => {
              onCenter();
              document.querySelector('.cg-map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            <Icon name="pin" /> Показать на карте
          </button>
        ) : null}
        {u.location?.map_url ? (
          <a className="cg-btn big ghost" href={u.location.map_url} target="_blank" rel="noreferrer">
            <Icon name="external" /> Открыть в картах
          </a>
        ) : null}
      </div>
    </section>
  );
}

// --- route ---------------------------------------------------------------------------------------------
export function RouteCard({ u, active }: { u: any; active: any }) {
  const ar = u.active_route;
  if (!u.permissions?.routes) {
    return (
      <section className="cg-card">
        <div className="cg-empty">
          <div className="ico">
            <Icon name="eyeOff" />
          </div>
          <div>Пользователь не делится с вами маршрутами — видно только местоположение и SOS.</div>
        </div>
      </section>
    );
  }
  if (!ar) {
    const last = u.last_route;
    return (
      <section className="cg-card" aria-labelledby="cg-route-h">
        <div className="cg-card-title">
          <Icon name="nav" />
          <h2 id="cg-route-h">Маршрут</h2>
        </div>
        <div className="cg-empty">
          <div className="ico">
            <Icon name="pin" />
          </div>
          <div>
            <div style={{ color: 'var(--text)', fontWeight: 600 }}>Сейчас не в пути</div>
            {u.permissions?.route_notifications ? <div>Когда маршрут начнётся, вы получите уведомление.</div> : null}
            {last ? (
              <div style={{ fontSize: 14 }}>
                Последний маршрут: «{last.destination?.name ?? 'точка на карте'}» · {meters(last.distance_m)} · {time(last.started_at ?? last.created_at)} ·{' '}
                {last.status === 'completed' ? 'дошёл(ла)' : last.status === 'cancelled' ? 'остановлен' : last.status}
              </div>
            ) : null}
          </div>
        </div>
      </section>
    );
  }
  const total = ar.distance_m ?? 0;
  const left = ar.remaining_m ?? active?.remaining_m ?? null;
  const progress = ar.progress ?? (left != null && total ? 1 - left / total : null);
  const pct = progress != null ? Math.round(Math.max(0, Math.min(1, progress)) * 100) : null;
  return (
    <section className="cg-card" aria-labelledby="cg-route-h">
      <div className="cg-card-title">
        <Icon name="nav" />
        <h2 id="cg-route-h">Маршрут сейчас</h2>
        <span className="spacer" />
        {ar.is_demo ? <span className="cg-chip demo">DEMO</span> : null}
      </div>
      <div className="cg-eyebrow">Куда</div>
      <div className="cg-route-dest">{ar.destination?.name ?? 'Точка на карте'}</div>
      <div
        className="cg-progress"
        role="progressbar"
        aria-label="Пройдено от маршрута"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        aria-valuetext={pct != null ? `пройдено ${pct} процентов` : 'нет данных'}
      >
        <span style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div className="muted" style={{ fontSize: 13 }}>
        {pct != null ? `Пройдено ${pct}%` : 'Прогресс появится с первой точкой'} · начат в {time(ar.started_at)}
      </div>
      <div className="cg-route-stats">
        <div>
          <div className="v num">{meters(left)}</div>
          <div className="l">осталось</div>
        </div>
        <div>
          <div className="v num">{ar.eta_at ? time(ar.eta_at) : '—'}</div>
          <div className="l">прибытие (оценка)</div>
        </div>
        <div>
          <div className="v num">{meters(total)}</div>
          <div className="l">весь путь</div>
        </div>
      </div>
    </section>
  );
}

// --- events ----------------------------------------------------------------------------------------------
export function EventsFeed({ events, unread, onMarkRead }: { events: any[]; unread: boolean; onMarkRead: () => void }) {
  const rows: ReactNode[] = [];
  let day = '';
  for (const e of events) {
    const d = dayLabel(e.created_at);
    if (d !== day) {
      day = d;
      rows.push(
        <li key={`d-${d}`} className="cg-day" aria-hidden="true">
          {d}
        </li>,
      );
    }
    const k = EVENT_KIND[e.event_type] ?? { icon: 'bell', cls: '' };
    const push = e.delivery?.push;
    rows.push(
      <li key={e.id} className={e.read_at ? 'read' : 'unread'}>
        <div className={`bub ${k.cls}`}>
          <Icon name={k.icon} size={20} />
        </div>
        <div>
          <div className="t">
            {e.title}
            {!e.read_at ? <span className="sr-only"> (новое)</span> : null}
          </div>
          <div className="b">{e.body}</div>
          <div className="w">
            {time(e.created_at)}
            {push?.devices ? ` · push принят сервисом на ${push.accepted} из ${push.devices} устр.` : ''}
          </div>
        </div>
      </li>,
    );
  }
  return (
    <section className="cg-card" aria-labelledby="cg-events-h">
      <div className="cg-card-title">
        <Icon name="bell" />
        <h2 id="cg-events-h">События</h2>
        {unread ? <span className="cg-chip recent">новые</span> : null}
        <span className="spacer" />
        {unread ? (
          <button className="cg-btn small ghost" onClick={onMarkRead}>
            Прочитано
          </button>
        ) : null}
      </div>
      {events.length ? (
        <ul className="cg-feed" aria-live="polite">
          {rows}
        </ul>
      ) : (
        <div className="muted">Пока событий нет. Здесь появятся начало маршрута, прибытие, SOS и долгое отсутствие связи.</div>
      )}
    </section>
  );
}

// --- invite / privacy ------------------------------------------------------------------------------------------
export function InviteCard({ code, setCode, onAccept, msg, title }: { code: string; setCode: (v: string) => void; onAccept: () => void; msg: string | null; title: string }) {
  const ready = code.replace(/[^A-Z0-9]/g, '').length >= 8;
  return (
    <section className="cg-card" aria-labelledby="cg-invite-h">
      <div className="cg-card-title">
        <Icon name="userPlus" />
        <h2 id="cg-invite-h">{title}</h2>
      </div>
      <form
        className="cg-code"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onAccept();
        }}
      >
        <label className="sr-only" htmlFor="cg-code">
          Код приглашения из приложения SLUH, 8 символов
        </label>
        <input id="cg-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="ABCD-2345" autoComplete="off" inputMode="text" maxLength={12} />
        <button className="cg-btn primary" type="submit" disabled={!ready}>
          Подключить
        </button>
      </form>
      <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
        Код создаёт сам пользователь в приложении: «Доверенный контакт» → «Подключить помощника». После ввода он(а) подтверждает подключение у себя.
      </div>
      {msg ? (
        <div role="status" style={{ marginTop: 8, fontWeight: 600 }}>
          {msg}
        </div>
      ) : null}
    </section>
  );
}

export function SharedCard({ u, onLeave }: { u: any; onLeave: () => void }) {
  const items = [
    u.permissions.location && 'местоположение',
    u.permissions.routes && 'маршруты',
    u.permissions.route_notifications && 'уведомления о маршруте',
    u.permissions.sos && 'сигналы SOS',
  ].filter(Boolean) as string[];
  return (
    <section className="cg-card" aria-labelledby="cg-shared-h">
      <div className="cg-card-title">
        <Icon name="shield" />
        <h2 id="cg-shared-h">Что вам доверили</h2>
      </div>
      <div className="cg-shared">
        {items.length ? items.map((x) => <span key={x} className="cg-chip">{x}</span>) : <span className="cg-chip">только SOS</span>}
      </div>
      <div className="muted" style={{ fontSize: 13, margin: '10px 0' }}>
        {shortName(u.name)} в любой момент может выключить передачу или отключить вас в приложении. Вы видите только то, что разрешено.
      </div>
      <button className="cg-btn danger small" onClick={onLeave}>
        Отключиться от {shortName(u.name)}
      </button>
    </section>
  );
}

export function Welcome({ invite }: { invite: ReactNode }) {
  return (
    <>
      <section className="cg-card cg-welcome">
        <div>
          <span className="cg-eyebrow">Кабинет помощника SLUH</span>
          <h2>Будьте рядом, даже когда вы далеко</h2>
          <p className="muted" style={{ margin: '0 0 16px' }}>
            Когда близкий человек подключит вас, здесь будет видно, где он сейчас, куда идёт и сколько осталось. Сигнал SOS придёт сразу —
            со звуком и уведомлением.
          </p>
          <ol className="cg-steps">
            <li>Человек открывает SLUH → «Доверенный контакт» → «Подключить помощника» и называет вам код.</li>
            <li>Вы вводите код здесь и нажимаете «Подключить».</li>
            <li>Он(а) подтверждает подключение у себя и выбирает, что вам передавать.</li>
          </ol>
        </div>
        <div className="cg-wave" aria-hidden="true">
          {[0.5, 0.8, 1, 0.7, 0.9, 0.6, 0.4].map((h, i) => (
            <span key={i} style={{ height: `${h * 100}%`, animationDelay: `${i * 0.12}s` }} />
          ))}
        </div>
      </section>
      {invite}
    </>
  );
}
